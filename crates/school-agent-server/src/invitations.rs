use crate::{
    accounts::Account,
    api::{ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::get,
    Extension, Json, Router,
};
use serde::Deserialize;
use serde_json::Value;
use sqlx::Row;
use uuid::Uuid;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/invitations", get(list).post(invite))
        .route("/api/invitations/{id}", axum::routing::post(respond))
}
fn bad(msg: &str) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, msg.into())
}
pub async fn list(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
) -> ApiResult<Json<Vec<Value>>> {
    Ok(Json(sqlx::query_scalar(
 "SELECT jsonb_build_object('id',i.id,'teamId',i.team_id,'teamName',t.name,'email',u.email,
 'role',i.role,'incoming',i.recipient=$1,'sender',a.email,'expiresAt',i.expires_at)
 FROM team_invitations i JOIN teams t ON i.team_id=t.id JOIN users u ON u.id=i.recipient JOIN users a ON a.id=i.sender
 WHERE (i.recipient=$1 OR team_role(t.id,$1) IN ('owner','admin')) AND expires_at>now()
 AND team_role(t.id,i.sender) IN ('owner','admin') AND team_role(t.id,i.recipient) IS NULL ORDER BY expires_at")
 .bind(me.id).fetch_all(&s.db).await?))
}
#[derive(Deserialize, schemars::JsonSchema)]
pub struct Invite {
    pub team_id: String,
    pub email: String,
    pub role: String,
}
pub async fn invite(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Json(b): Json<Invite>,
) -> ApiResult<Json<Value>> {
    if !matches!(b.role.as_str(), "admin" | "editor" | "reader") {
        return Err(bad("Rôle invalide"));
    }
    let team = Uuid::parse_str(&b.team_id).map_err(|_| bad("Équipe invalide"))?;
    let invitation:Option<Value>=sqlx::query_scalar(
 "INSERT INTO team_invitations(team_id,recipient,sender,role)
 SELECT $1,id,$2,$3 FROM users WHERE email=$4 AND team_role($1,$2) IN ('admin','owner') AND team_role($1,id) IS NULL
 ON CONFLICT(team_id,recipient) DO UPDATE SET id=gen_random_uuid(),sender=$2,role=$3,expires_at=now()+interval '7 days'
 RETURNING jsonb_build_object('id',id,'expiresAt',expires_at,'delivery','school-agent')")
 .bind(team).bind(me.id).bind(b.role).bind(b.email.trim().to_lowercase()).fetch_optional(&s.db).await?;
    Ok(Json(invitation.ok_or_else(|| {
        bad("Vérifiez vos droits et l’adresse d’un compte School Agent existant hors de l’équipe")
    })?))
}
#[derive(Deserialize)]
pub struct Decision {
    pub action: String,
}
pub async fn respond(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Path(id): Path<Uuid>,
    Json(b): Json<Decision>,
) -> ApiResult<StatusCode> {
    let cancel = match b.action.as_str() {
        "cancel" => true,
        "accept" | "decline" => false,
        _ => return Err(bad("Décision invalide")),
    };
    let mut tx = s.db.begin().await?;
    let r=sqlx::query("DELETE FROM team_invitations WHERE id=$1 AND expires_at>now() AND
 (($3 AND team_role(team_id,$2) IN ('admin','owner')) OR (NOT $3 AND recipient=$2 AND team_role(team_id,sender) IN ('admin','owner')))
 RETURNING team_id,role").bind(id).bind(me.id).bind(cancel).fetch_optional(&mut *tx).await?.ok_or_else(||bad("Invitation indisponible"))?;
    if b.action == "accept" {
        let result=sqlx::query("INSERT INTO team_members(team_id,user_id,role) SELECT $1,$2,$3 WHERE team_role($1,$2) IS NULL ON CONFLICT DO NOTHING")
 .bind(r.get::<Uuid,_>("team_id")).bind(me.id).bind(r.get::<String,_>("role")).execute(&mut *tx).await?;
        if result.rows_affected() != 1 {
            return Err(bad("Déjà membre"));
        }
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
