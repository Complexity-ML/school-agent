//! Lecture du document Yjs côté serveur, pour produire un instantané JSON du canevas.

use school_agent_core::{Canvas, CardInstance, Wire, Zone};
use serde::de::DeserializeOwned;
use yrs::types::ToJson;
use yrs::{Any, Doc, Map, MapRef, ReadTxn, Transact};

fn read_map<T: DeserializeOwned, Tx: ReadTxn>(txn: &Tx, map: &MapRef) -> Vec<T> {
    map.iter(txn)
        .filter_map(|(_, v)| {
            let any: Any = v.to_json(txn);
            let mut s = String::new();
            any.to_json(&mut s);
            serde_json::from_str(&s).ok()
        })
        .collect()
}

pub fn canvas(doc: &Doc) -> Canvas {
    // Les maps racine sont récupérées AVANT d'ouvrir la transaction de lecture :
    // `get_or_insert_map` prend une transaction d'écriture et bloquerait sinon.
    let (cards, wires, zones) = (doc.get_or_insert_map("cards"), doc.get_or_insert_map("wires"), doc.get_or_insert_map("zones"));
    let txn = doc.transact();
    let cards: Vec<CardInstance> = read_map(&txn, &cards);
    let wires: Vec<Wire> = read_map(&txn, &wires);
    let zones: Vec<Zone> = read_map(&txn, &zones);
    Canvas { cards, wires, zones }
}

/// Ping du plan : quelles zones répondent, et où il manque un fil.
pub fn ping(canvas: &Canvas) -> school_agent_core::ping::Ping {
    school_agent_core::ping::ping(canvas, |kind| school_agent_core::catalog::find(kind).is_some_and(|k| k.family == school_agent_core::CardFamily::Trigger))
}

/// Contenu brut d'une map racine (`live`, `runs`, `proposals`) en JSON, clé → valeur.
pub fn map_json(doc: &Doc, name: &str) -> serde_json::Map<String, serde_json::Value> {
    let map = doc.get_or_insert_map(name);
    let txn = doc.transact();
    map.iter(&txn)
        .filter_map(|(k, v)| {
            let any: Any = v.to_json(&txn);
            let mut s = String::new();
            any.to_json(&mut s);
            serde_json::from_str(&s).ok().map(|v| (k.to_string(), v))
        })
        .collect()
}
