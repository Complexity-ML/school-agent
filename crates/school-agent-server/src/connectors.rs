use crate::{
    accounts::Account,
    api::{ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{get, patch},
    Extension, Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/connectors", get(list))
        .route("/api/connectors/{id}", patch(update).delete(revoke))
}
async fn list(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
) -> ApiResult<Json<Value>> {
    let grants: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',g.id,'name',coalesce(nullif(c.name,''),'Client MCP'),
 'authorizedAt',g.created_at,'lastUsedAt',g.last_used_at,'canEdit',g.can_edit,'canManage',g.can_manage,'canBounds',g.can_bounds,
 'expiresAt',(SELECT max(expires_at) FROM oauth_tokens WHERE grant_id=g.id))
 FROM mcp_grants g JOIN oauth_clients c ON c.id=g.client_id
 WHERE g.user_id=$1 AND EXISTS(SELECT FROM oauth_tokens WHERE grant_id=g.id AND expires_at>now())
 ORDER BY g.created_at DESC",
    )
    .bind(me.id)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(json!({"url":s.auth.mcp_url(),"grants":grants})))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Access {
    can_edit: Option<bool>,
    can_manage: Option<bool>,
    can_bounds: Option<bool>,
}
fn result(count: u64) -> ApiResult<StatusCode> {
    if count == 0 {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "Autorisation introuvable".into(),
        ));
    }
    Ok(StatusCode::NO_CONTENT)
}
async fn update(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Path(id): Path<Uuid>,
    Json(body): Json<Access>,
) -> ApiResult<StatusCode> {
    let r=sqlx::query("UPDATE mcp_grants SET can_edit=coalesce($3,can_edit),can_manage=coalesce($4,can_manage),can_bounds=coalesce($5,can_bounds) WHERE id=$1 AND user_id=$2 AND EXISTS(SELECT FROM oauth_tokens WHERE grant_id=$1 AND expires_at>now())")
 .bind(id).bind(me.id).bind(body.can_edit).bind(body.can_manage).bind(body.can_bounds).execute(&s.db).await?;
    result(r.rows_affected())
}
async fn revoke(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let r = sqlx::query("DELETE FROM mcp_grants WHERE id=$1 AND user_id=$2")
        .bind(id)
        .bind(me.id)
        .execute(&s.db)
        .await?;
    result(r.rows_affected())
}
