//! Salles de collaboration : un document Yjs par projet, partagé par tous les onglets ouverts.
//!
//! Le protocole est celui de `y-websocket` (messages y-sync + awareness), donc le
//! `WebsocketProvider` du front se connecte directement à `/ws/{projet}`.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::ws::{Message as WsMessage, WebSocket};
use futures::{SinkExt, StreamExt};
use sqlx::PgPool;
use tokio::sync::{broadcast, Mutex as AsyncMutex};
use uuid::Uuid;
use yrs::sync::{Awareness, AwarenessUpdate, DefaultProtocol, Message, Protocol, SyncMessage};
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::{Encode, Encoder, EncoderV1};
use yrs::{ClientID, Doc, ReadTxn, StateVector, Transact, TransactionMut, Update};

/// Un message à diffuser, avec l'identifiant de la connexion qui l'a produit.
type Broadcast = (u64, Arc<Vec<u8>>);

pub struct Room {
    pub project: Uuid,
    awareness: Mutex<Awareness>,
    tx: broadcast::Sender<Broadcast>,
    dirty: Arc<AtomicBool>,
}

impl Room {
    /// Lecture seule du document, pour l'API (instantané JSON, coûts).
    pub fn with_doc<R>(&self, f: impl FnOnce(&Doc) -> R) -> R {
        let a = self.awareness.lock().unwrap();
        f(a.doc())
    }

    fn encode_state(&self) -> Vec<u8> {
        self.with_doc(|d| d.transact().encode_state_as_update_v1(&StateVector::default()))
    }
}

pub struct Rooms {
    db: PgPool,
    rooms: AsyncMutex<HashMap<Uuid, Arc<Room>>>,
    next_conn: AtomicU64,
}

impl Rooms {
    pub fn new(db: PgPool) -> Self {
        Self { db, rooms: AsyncMutex::new(HashMap::new()), next_conn: AtomicU64::new(1) }
    }

    /// Renvoie la salle du projet, en la chargeant depuis Postgres si besoin.
    pub async fn get(&self, project: Uuid) -> anyhow::Result<Arc<Room>> {
        let mut rooms = self.rooms.lock().await;
        if let Some(r) = rooms.get(&project) {
            return Ok(r.clone());
        }
        let doc = Doc::new();
        if let Some(state) = crate::db::load_doc(&self.db, project).await? {
            let update = Update::decode_v1(&state)?;
            doc.transact_mut().apply_update(update)?;
        }
        let (tx, _) = broadcast::channel(256);
        let dirty = Arc::new(AtomicBool::new(false));
        {
            let tx = tx.clone();
            let dirty = dirty.clone();
            doc.observe_update_v1("school-agent-room", move |_txn: &TransactionMut, e| {
                dirty.store(true, Ordering::Relaxed);
                let mut enc = EncoderV1::new();
                Message::Sync(SyncMessage::Update(e.update.clone())).encode(&mut enc);
                // 0 = émis par le serveur : envoyé à tout le monde.
                let _ = tx.send((0, Arc::new(enc.to_vec())));
            })?;
        }
        let room = Arc::new(Room {
            project,
            awareness: Mutex::new(Awareness::new(doc)),
            tx,
            dirty,
        });
        spawn_saver(self.db.clone(), Arc::downgrade(&room));
        rooms.insert(project, room.clone());
        Ok(room)
    }

    /// Projet supprimé : sans cela, sa salle essayait de l'enregistrer toutes les 2 s, sans fin.
    /// Les connexions encore ouvertes se ferment d'elles-mêmes, faute de rôle.
    pub async fn forget(&self, project: Uuid) {
        self.rooms.lock().await.remove(&project);
    }

    /// Fait vivre une connexion WebSocket dans la salle du projet.
    pub async fn serve(&self, room: Arc<Room>, socket: WebSocket, headers: axum::http::HeaderMap) {
        let conn = self.next_conn.fetch_add(1, Ordering::Relaxed);
        let (mut sink, mut stream) = socket.split();
        let mut rx = room.tx.subscribe();

        // Étape 1 du protocole : on envoie notre vecteur d'état et l'awareness actuelle.
        let hello = {
            let a = room.awareness.lock().unwrap();
            let mut enc = EncoderV1::new();
            DefaultProtocol.start(&a, &mut enc).map(|_| enc.to_vec())
        };
        match hello {
            Ok(bytes) => {
                if sink.send(WsMessage::Binary(bytes.into())).await.is_err() {
                    return;
                }
            }
            Err(e) => {
                tracing::warn!(?e, "start y-sync");
                return;
            }
        }

        let (out_tx, mut out_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(64);
        let writer = tokio::spawn(async move {
            loop {
                tokio::select! {
                    Some(bytes) = out_rx.recv() => {
                        if sink.send(WsMessage::Binary(bytes.into())).await.is_err() { break; }
                    }
                    msg = rx.recv() => match msg {
                        Ok((from, bytes)) if from != conn => {
                            if sink.send(WsMessage::Binary(bytes.to_vec().into())).await.is_err() { break; }
                        }
                        Ok(_) => {}
                        Err(broadcast::error::RecvError::Lagged(_)) => {}
                        Err(_) => break,
                    },
                    else => break,
                }
            }
        });

        // Clients Yjs vus sur cette connexion, pour effacer leur curseur à la déconnexion.
        let mut clients: HashSet<ClientID> = HashSet::new();

        loop {
            let msg = tokio::time::timeout(Duration::from_secs(2),stream.next()).await;
            let Some(user) = crate::accounts::session_account(&self.db,&headers).await else { break };
            let Ok(Some(role)) = crate::db::role(&self.db, room.project,user.id).await else { break };
            let msg = match msg {
                Err(_) => continue,
                Ok(Some(Ok(msg))) => msg,
                _ => break,
            };
            let data = match msg {
                WsMessage::Binary(b) => b.to_vec(),
                WsMessage::Close(_) => break,
                _ => continue,
            };
            let replies = match handle(&room, conn, &data, &mut clients, role == "reader") {
                Ok(r) => r,
                Err(e) => {
                    tracing::warn!(?e, "message y-sync invalide");
                    continue;
                }
            };
            for r in replies {
                if out_tx.send(r).await.is_err() {
                    break;
                }
            }
        }

        // Déconnexion : on retire les curseurs de ce client chez les autres.
        if !clients.is_empty() {
            let update = {
                let mut a = room.awareness.lock().unwrap();
                for c in &clients {
                    a.remove_state(*c);
                }
                a.update_with_clients(clients.iter().copied())
            };
            if let Ok(u) = update {
                let _ = room.tx.send((conn, Arc::new(Message::Awareness(u).encode_v1())));
            }
        }
        writer.abort();
    }
}

/// Traite un paquet y-sync reçu d'un client. Renvoie les réponses à lui envoyer.
fn handle(room: &Room, conn: u64, data: &[u8], clients: &mut HashSet<ClientID>, readonly: bool) -> anyhow::Result<Vec<Vec<u8>>> {
    use yrs::updates::decoder::DecoderV1;
    let mut decoder = DecoderV1::from(data);
    let reader = yrs::sync::MessageReader::new(&mut decoder);
    let mut replies = Vec::new();
    for msg in reader {
        let msg = msg?;
        if readonly && !matches!(&msg, Message::Sync(SyncMessage::SyncStep1(_)) | Message::Awareness(_) | Message::AwarenessQuery) {
            continue;
        }
        // L'awareness (curseurs, sélection) est relayée telle quelle aux autres.
        if let Message::Awareness(update) = &msg {
            clients.extend(update.clients.keys().copied());
            relay_awareness(room, conn, update.clone());
        }
        let mut a = room.awareness.lock().unwrap();
        if let Some(reply) = DefaultProtocol.handle_message(&mut a, msg)? {
            replies.push(reply.encode_v1());
        }
    }
    Ok(replies)
}

fn relay_awareness(room: &Room, conn: u64, update: AwarenessUpdate) {
    let bytes = Message::Awareness(update).encode_v1();
    let _ = room.tx.send((conn, Arc::new(bytes)));
}

/// Sauvegarde le document dans Postgres toutes les 2 secondes s'il a changé.
fn spawn_saver(db: PgPool, room: std::sync::Weak<Room>) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(2));
        loop {
            tick.tick().await;
            let Some(room) = room.upgrade() else { break };
            if room.dirty.swap(false, Ordering::Relaxed) {
                let state = room.encode_state();
                let canvas = room.with_doc(crate::snapshot::canvas);
                if let Err(e) = crate::triggers::sync(&db, room.project, &canvas).await {
                    tracing::warn!(?e, project = %room.project, "horaires du canevas");
                }
                if let Err(e) = crate::db::save_doc(&db, room.project, &state).await {
                    tracing::error!(?e, project = %room.project, "sauvegarde du canevas");
                    room.dirty.store(true, Ordering::Relaxed);
                }
            }
        }
    });
}
