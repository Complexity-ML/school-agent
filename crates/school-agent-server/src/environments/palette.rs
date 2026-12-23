use super::discovery::{self, Source};
use crate::{api::ApiResult, AppState};
use anyhow::{ensure, Context, Result};
use axum::{
    extract::{Path, State},
    Json,
};
use school_agent_core::CardInstance;
use serde_json::{json, Value};
use sqlx::{PgPool, Row};
use uuid::Uuid;

pub async fn list(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<Value>> {
    Ok(Json(for_project(&s.db, id).await?))
}
fn binding(item: &Value, callable: bool) -> (&'static str, &'static str) {
    match item["kind"].as_str() {
        Some("event") => ("source_event", "Événement à transmettre"),
        Some("resource") if item["fields"].as_array().is_some_and(|a| !a.is_empty()) => {
            ("source_resource", "Projection des champs reçus")
        }
        Some("action") if callable && discovery::access_of(item) == "read" => {
            ("source_action", "Lecture")
        }
        Some("action") if callable => ("source_write", "Écriture · validation humaine"),
        _ => ("", "Description seule"),
    }
}
pub fn builtins(beta: bool) -> Vec<&'static str> {
    let mut ids = vec![
        "manual",
        "webhook",
        "schedule",
        "map_fields",
        "condition",
        "wait",
        "human_approval",
        // Agent du bot (Nebius Token Factory).
        "agent_order",
        "agent_goal",
    ];
    // Une carte par outil du bot Minecraft.
    ids.extend([
        "mc_look_around", "mc_inventory", "mc_come_to_player", "mc_follow_player", "mc_go_to", "mc_dig_block",
        "mc_place_block", "mc_craft_item", "mc_smelt_item", "mc_eat", "mc_build_plan", "mc_build_home", "mc_decorate_home", "mc_reinforce_home", "mc_take_shelter", "mc_strategy", "mc_fights", "mc_wiki", "mc_explore", "mc_hunt", "mc_say", "mc_stop",
    ]);
    if beta {
        ids.extend(["bounds", "verify"])
    }
    ids
}
pub async fn for_project(db: &PgPool, project: Uuid) -> Result<Value> {
    let beta =
        sqlx::query_scalar("SELECT beta_bounded FROM projects WHERE id=$1 AND archived_at IS NULL")
            .bind(project)
            .fetch_one(db)
            .await?;
    let rows=sqlx::query("SELECT e.id,e.name,e.kind,e.capabilities,e.error,(e.url IS NOT NULL OR e.source_key IS NOT NULL) AS callable FROM environments e JOIN project_environments p ON p.environment_id=e.id WHERE p.project_id=$1 ORDER BY e.name,e.id").bind(project).fetch_all(db).await?;
    let mut entries = vec![];
    for row in rows {
        let id: Uuid = row.get("id");
        let error: Option<String> = row.get("error");
        let callable = row.get::<bool, _>("callable");
        let capabilities: Value = row.get("capabilities");
        let mut cards = vec![];
        for item in capabilities.as_array().into_iter().flatten() {
            let (kind, mode) = if error.is_none() {
                binding(item, callable)
            } else {
                ("", "Service indisponible")
            };
            cards.push(json!({"label":item["name"],"type":item["kind"],"kind":kind,"mode":mode,"fields":item["fields"],"access":item["access"],"config":{"environmentId":id,"capabilityId":item["id"]}}));
        }
        entries.push(json!({"id":id,"name":row.get::<String,_>("name"),"kind":row.get::<String,_>("kind"),"cards":cards,"error":error}));
    }
    Ok(
        json!({"sources":entries,"builtins":builtins(beta),"inbound":std::env::var("SCHOOL_AGENT_INBOUND_TOKEN").is_ok_and(|v|!v.is_empty())}),
    )
}
pub async fn resolve(
    db: &PgPool,
    project: Uuid,
    card: &CardInstance,
) -> Result<(Value, Option<Source>)> {
    let val = |k: &str| {
        card.config
            .get(k)
            .and_then(Value::as_str)
            .context("Association au service absente")
    };
    let id = Uuid::parse_str(val("environmentId")?)?;
    let cap = val("capabilityId")?;
    let row=sqlx::query("SELECT c.item FROM environments e JOIN project_environments p ON p.environment_id=e.id CROSS JOIN LATERAL jsonb_array_elements(e.capabilities) c(item) WHERE p.project_id=$1 AND e.id=$2 AND e.error IS NULL AND c.item->>'id'=$3").bind(project).bind(id).bind(cap).fetch_optional(db).await?.context("Service détaché, indisponible ou opération retirée")?;
    let item: Value = row.get("item");
    let source = crate::services::source_of(db, id).await?;
    ensure!(
        binding(&item, source.is_some()).0 == card.kind,
        "Opération indisponible pour ce projet"
    );
    Ok((item, source))
}
pub async fn execute(
    db: &PgPool,
    project: Uuid,
    card: &CardInstance,
    input: Value,
) -> Result<Value> {
    let (item, source) = resolve(db, project, card).await?;
    let fields = item["fields"].as_array();
    let extract = |v: &Value| -> Result<serde_json::Map<String, Value>> {
        let obj = v.as_object().context("Objet JSON attendu")?;
        Ok(fields
            .into_iter()
            .flatten()
            .filter_map(|f| f.as_str())
            .filter_map(|k| obj.get(k).map(|v| (k.to_owned(), v.clone())))
            .collect())
    };
    match card.kind.as_str() {
        "source_event" => Ok(input),
        "source_resource" => {
            let rows = input
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or(std::slice::from_ref(&input));
            let mut result = vec![];
            for r in rows {
                let data = extract(r)?;
                ensure!(
                    !data.is_empty(),
                    "Aucun champ de la source dans les données reçues"
                );
                result.push(Value::Object(data));
            }
            Ok(Value::Array(result))
        }
        "source_action" | "source_write" => {
            let src = source.context("Service absent")?;
            let op = item["id"].as_str().context("Opération absente")?;
            let data = if src.kind == "app" {
                tokio::time::timeout(
                    std::time::Duration::from_secs(25),
                    super::apps::call(db, &src.id, &src.url, &src.token, op, extract(&input)?),
                )
                .await?
            } else {
                tokio::time::timeout(std::time::Duration::from_secs(25), src.call(op, extract(&input)?))
                    .await?
            }
            .map_err(|e| anyhow::anyhow!("Échec de l’appel : {e}"))?;
            ensure!(
                serde_json::to_vec(&data)?.len() <= 1_048_576,
                "Résultat trop volumineux"
            );
            Ok(data)
        }
        _ => anyhow::bail!("Carte inconnue"),
    }
}
