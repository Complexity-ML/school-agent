//! Activités Temporal : tout ce qui touche au monde extérieur (base, cartes, canevas).

use std::collections::BTreeMap;
use std::future::Future;
use std::sync::Arc;

use school_agent_core::{BoundsPolicy, BoundsState, CardInstance, Wire};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::PgPool;
use temporalio_macros::activities;
use temporalio_sdk::activities::{ActivityContext, ActivityError};
use uuid::Uuid;

use super::cards::{self, CardOutcome};
use super::live;
use crate::rooms::Rooms;

pub struct Activities {
    pub db: PgPool,
    pub rooms: Arc<Rooms>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunCardCall {
    pub project: Uuid,
    pub run_id: String,
    pub card: CardInstance,
    pub input: Value,
    pub out_wires: Vec<Wire>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportCall {
    pub project: Uuid,
    pub run_id: String,
    pub card_id: String,
    pub status: String,
    pub message: String,
    pub outputs: BTreeMap<String, Value>,
    pub out_wires: Vec<Wire>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoundsKey {
    pub project: Uuid,
    pub card_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveBoundsCall {
    pub project: Uuid,
    pub run_id: String,
    pub card_id: String,
    pub state: BoundsState,
    pub policy: BoundsPolicy,
    pub processed: usize,
    pub remaining: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FinishCall {
    pub project: Uuid,
    pub run_id: String,
    pub status: String,
    pub message: String,
}

impl Activities {
    async fn report_inner(&self, r: &ReportCall) -> anyhow::Result<()> {
        let first_out = r.outputs.values().next();
        let mut entries = vec![live::card_entry(&r.card_id, &r.run_id, &r.status, &r.message, first_out)];
        for w in &r.out_wires {
            if let Some(v) = r.outputs.get(&w.source_port) {
                entries.push(live::wire_entry(&w.id, &r.run_id, v, 0));
            }
        }
        live::write(&self.rooms, r.project, entries).await
    }
}

/// Donne un signe de vie à Temporal pendant une action longue : s'il cesse, le run sait qu'elle est perdue.
async fn alive<T>(ctx: &ActivityContext, work: impl Future<Output = T>) -> T {
    tokio::pin!(work);
    let mut beat = tokio::time::interval(std::time::Duration::from_secs(5));
    loop {
        tokio::select! {
            done = &mut work => return done,
            _ = beat.tick() => {
                if let Err(e) = ctx.record_heartbeat(()).await {
                    tracing::warn!("signe de vie non envoyé : {e}");
                }
            }
        }
    }
}

#[activities]
impl Activities {
    /// Exécute une carte et renvoie ses traces sur le canevas.
    #[activity]
    pub async fn run_card(self: Arc<Self>, ctx: ActivityContext, call: RunCardCall) -> Result<CardOutcome, ActivityError> {
        live::write(&self.rooms, call.project, vec![live::card_entry(&call.card.id, &call.run_id, "running", "En cours…", None)]).await?;
        // Les réglages absents prennent la valeur par défaut du catalogue.
        let mut card = call.card.clone();
        if let Some(kind) = school_agent_core::catalog::find(&card.kind) {
            for f in kind.config {
                card.config.entry(f.key).or_insert(f.default);
            }
        }
        // Les capteurs du bot sont toujours accessibles aux Conditions (input.sensors…, input.inventory…).
        let mut input = call.input;
        if card.kind == "condition" && input.get("sensors").is_none() {
            let rule = card.config.get("rule").and_then(Value::as_str).unwrap_or("");
            let bot_keys = ["input.sensors", "input.inventory", "input.health", "input.food", "input.position", "input.explored", "input.home", "input.strategies"];
            let needs = card.config.get("needs").and_then(Value::as_str).unwrap_or("");
            if bot_keys.iter().any(|k| rule.contains(k) || needs.contains(k)) {
                if let Ok(state) = super::bot::state().await {
                    input = super::bot::with_state(input, &state);
                }
            }
        }
        let outcome = match alive(&ctx, cards::run(&self.db, call.project, &card, input)).await {
            Ok(o) => o,
            Err(e) => CardOutcome::error(format!("Erreur : {e}")),
        };
        let status = if !outcome.ok {
            "error"
        } else if outcome.incident.is_some() {
            "incident"
        } else {
            "ok"
        };
        // Objectif atteint (et pas seulement remis à plus tard) : son quota monte sur le canevas, pour le prochain cycle.
        if card.kind == "condition" && outcome.outputs.contains_key("no") && outcome.message == "Non" {
            let raised = self.rooms.get(call.project).await?.with_doc(|d| super::growth::raise(&crate::snapshot::canvas(d), &card.id));
            let entries = raised.into_iter().map(|c| Ok(("cards", c.id.clone(), serde_json::to_value(c)?))).collect::<anyhow::Result<Vec<_>>>()?;
            if !entries.is_empty() {
                live::write(&self.rooms, call.project, entries).await?;
            }
        }
        self.report_inner(&ReportCall {
            project: call.project,
            run_id: call.run_id,
            card_id: call.card.id,
            status: status.into(),
            message: outcome.message.clone(),
            outputs: outcome.outputs.clone(),
            out_wires: call.out_wires,
        })
        .await?;
        Ok(outcome)
    }

    /// Statut d'une carte gérée par le workflow lui-même (validation humaine, attente, bornes).
    #[activity]
    pub async fn report(self: Arc<Self>, _ctx: ActivityContext, call: ReportCall) -> Result<(), ActivityError> {
        self.report_inner(&call).await?;
        Ok(())
    }

    #[activity]
    pub async fn load_bounds(self: Arc<Self>, _ctx: ActivityContext, key: BoundsKey) -> Result<BoundsState, ActivityError> {
        let row: Option<sqlx::types::Json<BoundsState>> =
            sqlx::query_scalar("SELECT state FROM bounds_state WHERE project_id = $1 AND card_id = $2")
                .bind(key.project)
                .bind(&key.card_id)
                .fetch_optional(&self.db)
                .await?;
        Ok(row.map(|j| j.0).unwrap_or_default())
    }

    #[activity]
    pub async fn request_review(self:Arc<Self>,_ctx:ActivityContext,call:(Uuid,String,String,u32,Value))->Result<Uuid,ActivityError>{
        let (project,run,card,batch,evidence)=call;
        let id=sqlx::query_scalar("INSERT INTO batch_reviews(project_id,run_id,card_id,batch,evidence) VALUES($1,$2::text::uuid,$3,$4,$5)
            ON CONFLICT(run_id,card_id,batch) DO UPDATE SET card_id=EXCLUDED.card_id RETURNING id")
            .bind(project).bind(run).bind(card).bind(batch as i32).bind(evidence).fetch_one(&self.db).await?;
        Ok(id)
    }

    /// Enregistre le palier et le compteur de confiance, et les affiche sur la carte Bornes.
    #[activity]
    pub async fn save_bounds(self: Arc<Self>, _ctx: ActivityContext, call: SaveBoundsCall) -> Result<(), ActivityError> {
        sqlx::query(
            "INSERT INTO bounds_state (project_id, card_id, state, updated_at) VALUES ($1, $2, $3, now())
             ON CONFLICT (project_id, card_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()",
        )
        .bind(call.project)
        .bind(&call.card_id)
        .bind(sqlx::types::Json(&call.state))
        .execute(&self.db)
        .await?;
        let tiers: Vec<String> = call.policy.tiers.iter().map(|t| t.label()).collect();
        live::write(
            &self.rooms,
            call.project,
            vec![(
                "live",
                format!("bounds:{}", call.card_id),
                json!({
                    "runId": call.run_id, "at": live::now_ms(), "tiers": tiers, "state": call.state,
                    "processed": call.processed, "remaining": call.remaining,
                }),
            )],
        )
        .await?;
        Ok(())
    }

    #[activity]
    pub async fn finish_run(self: Arc<Self>, _ctx: ActivityContext, call: FinishCall) -> Result<(), ActivityError> {
        let id: Uuid = call.run_id.parse()?;
        let row: Option<(String, Option<String>)> = sqlx::query_as(
            "UPDATE runs SET status = $2, message = $3, ended_at = now() WHERE id = $1 RETURNING trigger_card, zone_id",
        )
        .bind(id)
        .bind(&call.status)
        .bind(&call.message)
        .fetch_optional(&self.db)
        .await?;
        let (trigger, zone) = row.unwrap_or_default();
        live::write(
            &self.rooms,
            call.project,
            vec![(
                "runs",
                call.run_id.clone(),
                json!({ "status": call.status, "message": call.message, "endedAt": live::now_ms(), "trigger": trigger, "zoneId": zone }),
            )],
        )
        .await?;
        Ok(())
    }
}
