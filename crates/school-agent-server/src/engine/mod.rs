//! Moteur d'exécution : Temporal (SDK Rust). Le worker tourne dans le même processus que
//! l'API, ce qui permet aux activités d'écrire les traces directement dans le canevas.

pub mod bot;
mod dynamic;
mod growth;
pub mod activities;
pub mod cards;
pub mod live;
pub mod workflow;
mod zones;

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use school_agent_core::{BoundsPolicy, Plan};
use serde_json::{json, Value};
use sqlx::PgPool;
use temporalio_client::envconfig::LoadClientConfigProfileOptions;
use temporalio_client::{Client, ClientOptions, Connection, WorkflowSignalOptions, WorkflowStartOptions};
use temporalio_sdk::{Runtime, Worker, WorkerOptions};
use tokio::sync::RwLock;
use uuid::Uuid;

use crate::rooms::Rooms;
use activities::Activities;
use workflow::{Decision, FlowWorkflow, Role, RunInput};

pub const TASK_QUEUE: &str = "school-agent-flows";

#[derive(Default)]
pub struct Engine {
    client: RwLock<Option<Client>>,
}

impl Engine {
    pub async fn ready(&self) -> bool {
        self.client.read().await.is_some()
    }

    async fn client(&self) -> anyhow::Result<Client> {
        self.client.read().await.clone().context("moteur d'exécution indisponible (Temporal non connecté)")
    }

    /// Se connecte à Temporal (en réessayant tant qu'il démarre) puis lance le worker.
    /// Le worker vit sur son propre thread : son runtime n'a pas besoin d'être `Send`.
    pub fn spawn(self: &Arc<Self>, db: PgPool, rooms: Arc<Rooms>) {
        if std::env::var("TEMPORAL_ADDRESS").is_err() {
            tracing::warn!("TEMPORAL_ADDRESS absent : l'exécution des flux est désactivée");
            return;
        }
        let engine = self.clone();
        std::thread::Builder::new()
            .name("temporal-worker".into())
            .spawn(move || {
                let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("runtime du worker");
                rt.block_on(async move {
                    loop {
                        match engine.run_worker(db.clone(), rooms.clone()).await {
                            Ok(()) => tracing::warn!("worker Temporal arrêté, redémarrage"),
                            Err(e) => tracing::warn!(error = %e, "Temporal pas encore prêt, nouvel essai dans 3 s"),
                        }
                        *engine.client.write().await = None;
                        tokio::time::sleep(Duration::from_secs(3)).await;
                    }
                });
            })
            .expect("thread du worker");
    }

    async fn run_worker(&self, db: PgPool, rooms: Arc<Rooms>) -> anyhow::Result<()> {
        let runtime = Runtime::from_current_tokio(Default::default()).map_err(|e| anyhow::anyhow!("{e}"))?;
        let (conn_opts, client_opts) =
            ClientOptions::load_from_config(LoadClientConfigProfileOptions::default()).map_err(|e| anyhow::anyhow!("{e}"))?;
        let connection = Connection::connect(conn_opts).await.map_err(|e| anyhow::anyhow!("{e}"))?;
        let client = Client::new(connection, client_opts).map_err(|e| anyhow::anyhow!("{e}"))?;
        let options = WorkerOptions::new(TASK_QUEUE)
            .register_workflow::<FlowWorkflow>()
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .register_activities(Activities { db, rooms })
            .build();
        let mut worker = Worker::new(&runtime, client.clone(), options).map_err(|e| anyhow::anyhow!("{e}"))?;
        *self.client.write().await = Some(client);
        tracing::info!("worker Temporal prêt sur la file {TASK_QUEUE}");
        worker.run().await.map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(())
    }

    pub async fn start(&self, input: RunInput) -> anyhow::Result<String> {
        let client = self.client().await?;
        let workflow_id = format!("school-agent-{}", input.run_id);
        client
            .start_workflow(FlowWorkflow::run, input, WorkflowStartOptions::new(TASK_QUEUE, workflow_id.clone()).build())
            .await
            .map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(workflow_id)
    }

    pub async fn stop(&self, workflow_id: &str, reason: &str) -> anyhow::Result<()> {
        let client = self.client().await?;
        client
            .get_workflow_handle::<FlowWorkflow>(workflow_id)
            .signal(FlowWorkflow::stop, reason.to_string(), WorkflowSignalOptions::default())
            .await
            .map_err(|e| anyhow::anyhow!("{e}"))
    }

    pub async fn review(&self,wf:&str,id:Uuid,action:&str)->anyhow::Result<()>{
        self.client().await?.get_workflow_handle::<FlowWorkflow>(wf)
        .signal(FlowWorkflow::review,(id,action.to_owned()),WorkflowSignalOptions::default()).await.map_err(|e|anyhow::anyhow!("{e}"))
    }

    pub async fn decide(&self, workflow_id: &str, card_id: &str, approved: bool) -> anyhow::Result<()> {
        let client = self.client().await?;
        client
            .get_workflow_handle::<FlowWorkflow>(workflow_id)
            .signal(FlowWorkflow::decide, Decision { card_id: card_id.into(), approved }, WorkflowSignalOptions::default())
            .await
            .map_err(|e| anyhow::anyhow!("{e}"))
    }
}

/// Rôle de chaque carte du plan, à partir de son type et de ses réglages.
pub fn roles(plan: &Plan) -> BTreeMap<String, Role> {
    plan.steps
        .iter()
        .map(|c| {
            let role = match c.kind.as_str() {
                "human_approval" => Role::Human,
                "source_write" => Role::Approve,
                "wait" => Role::Wait { secs: parse_duration(c.config.get("duration").and_then(Value::as_str).unwrap_or("10s")) },
                "bounds" => Role::Bounds(BoundsPolicy::from_config(&c.config)),
                "verify" => Role::Verify,
                _ => Role::Normal,
            };
            (c.id.clone(), role)
        })
        .collect()
}

/// « 10s », « 5m », « 1h » → secondes (plafonné à 24 h).
pub fn parse_duration(s: &str) -> u64 {
    let s = s.trim();
    let (num, unit) = s.split_at(s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len()));
    let n: u64 = num.parse().unwrap_or(10);
    let secs = match unit.trim() {
        "m" | "min" => n.saturating_mul(60),
        "h" => n.saturating_mul(3600),
        _ => n,
    };
    secs.min(86_400)
}

/// Le projet a-t-il des cartes en bêta dans ce plan ?
pub fn uses_beta(plan: &Plan) -> bool {
    plan.steps.iter().any(|c| school_agent_core::catalog::find(&c.kind).is_some_and(|k| k.beta))
}

pub use zones::build;

pub fn run_entry(trigger: &str, zone: Option<&str>, zones: &[String], workflow_id: &str, payload: &Value) -> Value {
    json!({ "status": "running", "startedAt": live::now_ms(), "trigger": trigger, "zoneId": zone, "zoneIds": zones, "workflowId": workflow_id, "payload": payload })
}

pub fn new_run_id() -> String {
    Uuid::new_v4().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durations() {
        assert_eq!(parse_duration("10s"), 10);
        assert_eq!(parse_duration("10m"), 600);
        assert_eq!(parse_duration("2h"), 7200);
        assert_eq!(parse_duration("45"), 45);
        assert_eq!(parse_duration("999h"), 86_400);
    }
}
