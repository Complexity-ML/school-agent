use crate::{
    accounts::Account,
    api::{ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Extension, Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

pub async fn reviews(
    State(s): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<Value>>> {
    Ok(Json(sqlx::query_scalar(
 "SELECT jsonb_build_object('id',q.id,'runId',q.run_id,'cardId',q.card_id,'batch',batch,'evidence',evidence,
 'decision',decision,'reason',reason,'client',client,'recommendation',recommendation,'createdAt',q.created_at,
 'pending',decision IS NULL AND r.status='running') FROM batch_reviews q JOIN runs r ON r.id=q.run_id
 WHERE q.project_id=$1 ORDER BY (decision IS NULL AND r.status='running') DESC,q.created_at DESC LIMIT 100")
 .bind(id).fetch_all(&s.db).await?))
}
#[derive(Deserialize, schemars::JsonSchema)]
pub struct Review {
    pub project_id: String,
    pub review_id: String,
    /// recommend pour proposer à un humain, continue pour valider, hold pour conserver le palier, reduce pour redescendre, stop pour arrêter.
    pub action: String,
    pub reason: String,
}
fn bad(msg: &str) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, msg.into())
}
pub async fn decide(
    s: &AppState,
    id: Uuid,
    review: Uuid,
    account: Uuid,
    client: Option<&str>,
    action: &str,
    reason: &str,
) -> ApiResult<Value> {
    if !matches!(
        action,
        "recommend" | "continue" | "hold" | "reduce" | "stop"
    ) || reason.trim().is_empty()
        || reason.len() > 1200
    {
        return Err(bad("Décision ou justification invalide"));
    }
    let mut tx = s.db.begin().await?;
    let r=sqlx::query("SELECT q.evidence,r.workflow_id FROM batch_reviews q JOIN runs r ON r.id=q.run_id
 JOIN projects p ON p.id=q.project_id WHERE q.id=$1 AND q.project_id=$2 AND q.decision IS NULL AND r.status='running'
 AND p.archived_at IS NULL AND project_role(p,$3) IN ('owner','admin','editor') FOR UPDATE OF q")
 .bind(review).bind(id).bind(account).fetch_optional(&mut *tx).await?.ok_or_else(||bad("Lot indisponible ou déjà traité"))?;
    let evidence: Value = r.get("evidence");
    if action == "recommend" {
        sqlx::query("UPDATE batch_reviews SET recommendation=$2 WHERE id=$1")
            .bind(review)
            .bind(json!({"by":account,"client":client,"reason":reason}))
            .execute(&mut *tx)
            .await?;
    } else {
        if client.is_some()
            && (evidence["mode"] == "advice"
                || (evidence["mode"] != "adaptive" && matches!(action, "reduce" | "hold")))
        {
            return Err(bad(
                "Ce mode requiert une décision humaine ou un autre niveau de délégation",
            ));
        }
        sqlx::query("UPDATE batch_reviews SET decided_by=$2,client=$3,decision=$4,reason=$5,decided_at=now() WHERE id=$1")
 .bind(review).bind(account).bind(client).bind(action).bind(reason).execute(&mut *tx).await?;
        s.engine
            .review(r.get("workflow_id"), review, action)
            .await
            .map_err(|_| bad("Moteur indisponible"))?;
    }
    tx.commit().await?;
    Ok(json!({"id":review,"action":action}))
}
#[derive(Deserialize)]
pub struct Human {
    action: String,
}
pub async fn human(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Path((id, review)): Path<(Uuid, Uuid)>,
    Json(b): Json<Human>,
) -> ApiResult<Json<Value>> {
    Ok(Json(
        decide(&s, id, review, me.id, None, &b.action, "Décision humaine").await?,
    ))
}
