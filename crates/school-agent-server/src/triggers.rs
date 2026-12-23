//! Déclencheurs réels : « Appel entrant » (adresse secrète par carte) et « Horaire ».
use crate::{
    api::{launch, ApiError, ApiResult},
    AppState,
};
use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Extension, Json, Router,
};
use chrono::{DateTime, Utc};
use croner::{parser::CronParser, Cron};
use school_agent_core::Canvas;
use serde_json::{json, Value};
use std::collections::BTreeMap as Map;
use sqlx::{PgPool, Row};
use std::time::Duration;
use uuid::Uuid;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/projects/{id}/hooks/{card}", get(hook_address).post(new_hook))
        .route("/api/hooks/{token}", post(receive))
}

fn address(s: &AppState, token: &str) -> String {
    format!("{}/api/hooks/{token}", s.auth.public_url)
}

fn editor(role: &str) -> ApiResult<()> {
    if role == "reader" {
        return Err(ApiError(StatusCode::FORBIDDEN, "Lecture seule".into()));
    }
    Ok(())
}

/// Adresse actuelle de la carte, s'il y en a une.
async fn hook_address(
    Extension(role): Extension<String>,
    State(s): State<AppState>,
    Path((id, card)): Path<(Uuid, String)>,
) -> ApiResult<Json<Value>> {
    editor(&role)?;
    let sealed: Option<Vec<u8>> = sqlx::query_scalar("SELECT sealed FROM hooks WHERE project_id=$1 AND card_id=$2")
        .bind(id)
        .bind(&card)
        .fetch_optional(&s.db)
        .await?;
    let url = match sealed {
        Some(b) => Some(address(&s, &crate::secrets::open(&b).map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?)),
        None => None,
    };
    Ok(Json(json!({ "url": url })))
}

/// Crée (ou remplace) l'adresse secrète de la carte. L'ancienne cesse de fonctionner.
async fn new_hook(
    Extension(role): Extension<String>,
    State(s): State<AppState>,
    Path((id, card)): Path<(Uuid, String)>,
) -> ApiResult<Json<Value>> {
    editor(&role)?;
    let token = crate::auth::random_token();
    let sealed = crate::secrets::seal(&token).map_err(|e| ApiError(StatusCode::SERVICE_UNAVAILABLE, e.to_string()))?;
    sqlx::query(
        "INSERT INTO hooks(project_id,card_id,token_hash,sealed) VALUES($1,$2,$3,$4)
         ON CONFLICT (project_id,card_id) DO UPDATE SET token_hash=EXCLUDED.token_hash, sealed=EXCLUDED.sealed, created_at=now()",
    )
    .bind(id)
    .bind(&card)
    .bind(crate::auth::sha256_hex(&token))
    .bind(sealed)
    .execute(&s.db)
    .await?;
    Ok(Json(json!({ "url": address(&s, &token) })))
}

/// Reçoit un appel : JSON, formulaire, ou rien (corps vide).
async fn receive(
    State(s): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let row = sqlx::query("SELECT h.project_id, h.card_id FROM hooks h JOIN projects p ON p.id=h.project_id WHERE h.token_hash=$1 AND p.archived_at IS NULL")
        .bind(crate::auth::sha256_hex(&token))
        .fetch_optional(&s.db)
        .await?
        .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Adresse inconnue".into()))?;
    let kind = headers.get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("");
    let payload = if body.is_empty() { json!({}) } else { crate::inbound::decode(kind, &body)? };
    let (run, _) = launch(&s, row.get("project_id"), row.get::<String, _>("card_id").as_str(), payload, true).await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "runId": run }))))
}

// ------------------------------------------------------------------ horaires

fn text(config: &Map<String, Value>, key: &str, default: &str) -> String {
    match config.get(key) {
        Some(Value::String(s)) if !s.trim().is_empty() => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => default.to_string(),
    }
}

/// Expression cron (5 champs) à partir des réglages simples de la carte.
pub fn cron_of(config: &Map<String, Value>) -> Result<String, String> {
    let (h, m) = {
        let at = text(config, "heure", "08:00");
        let (h, m) = at.split_once([':', 'h']).unwrap_or((&at, "0"));
        let h: u32 = h.trim().parse().map_err(|_| "Heure invalide (ex. 08:00)")?;
        let m: u32 = if m.trim().is_empty() { 0 } else { m.trim().parse().map_err(|_| "Heure invalide (ex. 08:00)")? };
        if h > 23 || m > 59 {
            return Err("Heure invalide (ex. 08:00)".into());
        }
        (h, m)
    };
    let cron = match text(config, "frequence", "jour").as_str() {
        "minutes" => {
            let n: u32 = text(config, "minutes", "15").parse().map_err(|_| "Nombre de minutes invalide")?;
            if !(1..=59).contains(&n) {
                return Err("Entre 1 et 59 minutes".into());
            }
            format!("*/{n} * * * *")
        }
        // Dès que le cycle précédent est fini : le créneau attend la fin du run en cours (voir due).
        "continu" => "*/5 * * * * *".into(),
        "heure" => format!("{m} * * * *"),
        "jour" => format!("{m} {h} * * *"),
        "semaine" => format!("{m} {h} * * {}", text(config, "jour", "1")),
        "cron" => text(config, "cron", ""),
        _ => return Err("Fréquence inconnue".into()),
    };
    parse(&cron)?;
    Ok(cron)
}

fn parse(cron: &str) -> Result<Cron, String> {
    CronParser::new().parse(cron).map_err(|e| format!("Horaire invalide : {e}"))
}

fn zone(tz: &str) -> Result<chrono_tz::Tz, String> {
    tz.parse().map_err(|_| format!("Fuseau horaire inconnu : {tz}"))
}

/// Recopie les cartes « Horaire » du canevas dans la table des horaires.
pub async fn sync(db: &PgPool, project: Uuid, canvas: &Canvas) -> sqlx::Result<()> {
    let mut keep = vec![];
    for card in canvas.cards.iter().filter(|c| c.kind == "schedule") {
        let tz = text(&card.config, "fuseau", "Europe/Paris");
        let (Ok(cron), Ok(_)) = (cron_of(&card.config), zone(&tz)) else { continue };
        keep.push(card.id.clone());
        // Un horaire modifié repart de maintenant : pas de rattrapage des créneaux passés.
        sqlx::query(
            "INSERT INTO schedules(project_id,card_id,cron,tz) VALUES($1,$2,$3,$4)
             ON CONFLICT (project_id,card_id) DO UPDATE SET cron=EXCLUDED.cron, tz=EXCLUDED.tz,
               last_fire=CASE WHEN schedules.cron=EXCLUDED.cron AND schedules.tz=EXCLUDED.tz THEN schedules.last_fire ELSE now() END",
        )
        .bind(project)
        .bind(&card.id)
        .bind(cron)
        .bind(tz)
        .execute(db)
        .await?;
    }
    sqlx::query("DELETE FROM schedules WHERE project_id=$1 AND NOT (card_id = ANY($2))")
        .bind(project)
        .bind(&keep)
        .execute(db)
        .await?;
    Ok(())
}

/// Prochain passage après `after`, dans le fuseau de la carte.
pub fn next_fire(cron: &str, tz: &str, after: DateTime<Utc>) -> Result<DateTime<Utc>, String> {
    let tz = zone(tz)?;
    let next = parse(cron)?
        .find_next_occurrence(&after.with_timezone(&tz), false)
        .map_err(|e| e.to_string())?;
    Ok(next.with_timezone(&Utc))
}

/// Vérifie les horaires toutes les 2 secondes et lance les flux dus.
pub fn start(s: AppState) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(2));
        loop {
            tick.tick().await;
            if let Err(e) = due(&s).await {
                tracing::warn!(error = %e, "horaires");
            }
        }
    });
}

async fn due(s: &AppState) -> anyhow::Result<()> {
    let rows = sqlx::query(
        "SELECT sc.project_id, sc.card_id, sc.cron, sc.tz, sc.last_fire FROM schedules sc
         JOIN projects p ON p.id = sc.project_id WHERE p.archived_at IS NULL",
    )
    .fetch_all(&s.db)
    .await?;
    let now = Utc::now();
    for r in rows {
        let (project, card): (Uuid, String) = (r.get("project_id"), r.get("card_id"));
        let last: DateTime<Utc> = r.get("last_fire");
        let Ok(next) = next_fire(r.get("cron"), r.get("tz"), last) else { continue };
        if next > now {
            continue;
        }
        // Un horaire ne double pas sa propre partie : tant que le run précédent de cette carte tourne
        // (un cycle de survie plus long que l'intervalle), le créneau attend et part dès qu'il finit.
        if crate::db::trigger_running(&s.db, project, &card).await? {
            continue;
        }
        // Une seule instance prend le créneau ; les créneaux manqués (serveur arrêté) ne sont pas rejoués.
        let taken = sqlx::query("UPDATE schedules SET last_fire=$4 WHERE project_id=$1 AND card_id=$2 AND last_fire=$3")
            .bind(project)
            .bind(&card)
            .bind(last)
            .bind(now)
            .execute(&s.db)
            .await?
            .rows_affected()
            == 1;
        if taken {
            let payload = json!({ "heure": next.with_timezone(&zone(r.get("tz")).unwrap_or(chrono_tz::Europe::Paris)).to_rfc3339() });
            if let Err(e) = launch(s, project, &card, payload, false).await {
                tracing::warn!(error = %e.1, %project, card, "horaire non lancé");
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(v: Value) -> Map<String, Value> {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn simple_settings_become_cron() {
        assert_eq!(cron_of(&cfg(json!({"frequence":"jour","heure":"07:30"}))).unwrap(), "30 7 * * *");
        assert_eq!(cron_of(&cfg(json!({"frequence":"semaine","heure":"9h","jour":"5"}))).unwrap(), "0 9 * * 5");
        assert_eq!(cron_of(&cfg(json!({"frequence":"minutes","minutes":10}))).unwrap(), "*/10 * * * *");
        assert!(cron_of(&cfg(json!({"frequence":"jour","heure":"25:00"}))).is_err());
        let after = "2026-12-12T06:00:01Z".parse().unwrap();
        let again = next_fire(&cron_of(&cfg(json!({"frequence":"continu"}))).unwrap(), "Europe/Paris", after).unwrap();
        assert_eq!(again.to_rfc3339(), "2026-12-12T06:00:05+00:00", "en continu : à quelques secondes");
        assert!(cron_of(&cfg(json!({"frequence":"cron","cron":"n'importe quoi"}))).is_err());
    }

    #[test]
    fn next_fire_follows_time_zone() {
        let after = "2026-12-12T06:00:00Z".parse().unwrap();
        // 08:00 à Paris en hiver = 07:00 UTC.
        assert_eq!(next_fire("0 8 * * *", "Europe/Paris", after).unwrap().to_rfc3339(), "2026-12-12T07:00:00+00:00");
    }
}
