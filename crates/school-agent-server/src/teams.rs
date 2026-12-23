use crate::{
    accounts::Account,
    api::{ApiError, ApiResult},
    db, snapshot, AppState,
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post, put},
    Extension, Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;
use yrs::{Any, Doc, Map, ReadTxn, StateVector, Transact};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/teams", get(list).post(create))
        .route("/api/teams/{id}/members", put(member))
        .route("/api/projects/{id}/copy", post(copy))
        .route("/api/archive", get(archive))
        .route("/api/archive/{id}", post(restore))
}
fn denied() -> ApiError {
    ApiError(StatusCode::FORBIDDEN, "Action non autorisée".into())
}
fn bad(msg: &str) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, msg.into())
}
fn name(value: &str) -> ApiResult<&str> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > 120 {
        return Err(bad("Nom requis, 120 caractères maximum"));
    }
    Ok(value)
}
pub async fn list(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
) -> ApiResult<Json<Vec<Value>>> {
    Ok(Json(sqlx::query_scalar("SELECT jsonb_build_object('id',t.id,'name',t.name,'role',team_role(t.id,$1),
 'members',(SELECT jsonb_agg(jsonb_build_object('email',u.email,'role',team_role(t.id,u.id)) ORDER BY u.email)
 FROM users u WHERE u.id=t.owner_id OR EXISTS(SELECT FROM team_members m WHERE m.team_id=t.id AND m.user_id=u.id)))
 FROM teams t WHERE team_role(t.id,$1) IS NOT NULL ORDER BY name").bind(me.id).fetch_all(&s.db).await?))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct New {
    pub name: String,
    pub team_id: Option<Uuid>,
}
pub async fn create(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Json(b): Json<New>,
) -> ApiResult<Json<Value>> {
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO teams(id,name,owner_id) VALUES($1,$2,$3)")
        .bind(id)
        .bind(name(&b.name)?)
        .bind(me.id)
        .execute(&s.db)
        .await?;
    Ok(Json(json!({"id":id})))
}
#[derive(Deserialize)]
pub struct Member {
    pub email: String,
    pub role: Option<String>,
}
pub async fn member(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Path(id): Path<Uuid>,
    Json(b): Json<Member>,
) -> ApiResult<StatusCode> {
    let mut tx = s.db.begin().await?;
    let owner: Uuid = sqlx::query_scalar("SELECT owner_id FROM teams WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(denied)?;
    let admin: bool =
        sqlx::query_scalar("SELECT coalesce(team_role($1,$2) IN ('owner','admin'),false)")
            .bind(id)
            .bind(me.id)
            .fetch_one(&mut *tx)
            .await?;
    if !admin {
        return Err(denied());
    }
    let uid: Uuid = sqlx::query_scalar("SELECT id FROM users WHERE email=$1")
        .bind(b.email.trim().to_lowercase())
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| bad("Ce compte doit d’abord s’inscrire"))?;
    if uid == owner || uid == me.id {
        return Err(denied());
    }
    sqlx::query("DELETE FROM team_invitations WHERE team_id=$1 AND (recipient=$2 OR (sender=$2 AND $3))")
        .bind(id).bind(uid).bind(b.role.as_deref()!=Some("admin")).execute(&mut *tx).await?;
    if let Some(role) = b.role {
        if !matches!(role.as_str(), "admin" | "editor" | "reader") {
            return Err(bad("Rôle invalide"));
        }
        sqlx::query("INSERT INTO team_members VALUES ($1,$2,$3) ON CONFLICT(team_id,user_id) DO UPDATE SET role=$3").bind(id).bind(uid).bind(role).execute(&mut *tx).await?;
    } else {
        sqlx::query("DELETE FROM team_members WHERE team_id=$1 AND user_id=$2")
            .bind(id)
            .bind(uid)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn create_for(s:&AppState,user:Uuid,name:String,team_id:Option<Uuid>)->ApiResult<db::Project>{
    Ok(insert(s,user,New{name,team_id},None).await?.0)
}

async fn insert(
    s: &AppState,
    user: Uuid,
    b: New,
    canvas: Option<(Vec<u8>, bool)>,
) -> ApiResult<Json<db::Project>> {
    let id = Uuid::new_v4();
    let mut tx = s.db.begin().await?;
    let r=sqlx::query("INSERT INTO projects(id,name,owner_id,team_id,beta_bounded)
 SELECT $1,$2,CASE WHEN $4::uuid IS NULL THEN $3::uuid END,$4,$5 WHERE $4 IS NULL OR team_role($4,$3) IN ('owner','admin','editor')")
 .bind(id).bind(name(&b.name)?).bind(user).bind(b.team_id).bind(canvas.as_ref().is_some_and(|c|c.1)).execute(&mut *tx).await?;
    if r.rows_affected() == 0 {
        return Err(denied());
    }
    if let Some((bytes, _)) = canvas {
        sqlx::query("INSERT INTO canvas_docs(project_id,state) VALUES($1,$2)")
            .bind(id)
            .bind(bytes)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    response(s, id, user).await
}
async fn response(s: &AppState, id: Uuid, user: Uuid) -> ApiResult<Json<db::Project>> {
    let mut p = db::get_project(&s.db, id).await?.ok_or_else(denied)?;
    p.role = Some(db::role(&s.db, id, user).await?.ok_or_else(denied)?);
    Ok(Json(p))
}
pub async fn create_project(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Json(b): Json<New>,
) -> ApiResult<(StatusCode, Json<db::Project>)> {
    Ok((StatusCode::CREATED, insert(&s, me.id, b, None).await?))
}
pub async fn copy(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<db::Project>> {
    let p = db::get_project(&s.db, id).await?.ok_or_else(denied)?;
    let room = s.rooms.get(id).await?;
    let bytes = room.with_doc(|src| {
        let doc = Doc::new();
        for key in ["zones", "cards", "wires"] {
            let map = doc.get_or_insert_map(key);
            let mut tx = doc.transact_mut();
            for (k, v) in snapshot::map_json(src, key) {
                if let Ok(value) = Any::from_json(&v.to_string()) {
                    map.insert(&mut tx, k, value);
                }
            }
        }
        let tx = doc.transact();
        tx.encode_state_as_update_v1(&StateVector::default())
    });
    insert(
        &s,
        me.id,
        New {
            name: format!("Copie de {}", p.name).chars().take(120).collect(),
            team_id: None,
        },
        Some((bytes, p.beta_bounded)),
    )
    .await
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Patch {
    pub name: Option<String>,
    pub beta_bounded: Option<bool>,
    pub destination: Option<String>,
    pub archive: Option<bool>,
}
pub async fn patch_project(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Path(id): Path<Uuid>,
    Json(b): Json<Patch>,
) -> ApiResult<Json<Value>> {
    let mut tx = s.db.begin().await?;
    let role:String=sqlx::query_scalar("SELECT project_role(p,$2) FROM projects p WHERE id=$1 AND archived_at IS NULL AND project_role(p,$2) IN ('owner','admin','editor') FOR UPDATE").bind(id).bind(me.id).fetch_optional(&mut *tx).await?.ok_or_else(denied)?;
    let archive = b.archive.unwrap_or(false);
    if archive || b.destination.is_some() {
        if role == "editor" {
            return Err(denied());
        }
        if sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM runs WHERE project_id=$1 AND status='running')",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?
        {
            return Err(bad("Arrêtez les exécutions en cours"));
        }
    }
    if let Some(dest) = b.destination {
        let team = if dest == "personal" {
            None
        } else {
            Some(Uuid::parse_str(&dest).map_err(|_| bad("Équipe invalide"))?)
        };
        let r=sqlx::query("UPDATE projects SET team_id=$2, owner_id=CASE WHEN $2::uuid IS NULL THEN $3::uuid END WHERE id=$1 AND ($2 IS NULL OR team_role($2,$3) IN ('owner','admin'))").bind(id).bind(team).bind(me.id).execute(&mut *tx).await?;
        if r.rows_affected() == 0 {
            return Err(denied());
        }
        sqlx::query("DELETE FROM project_environments WHERE project_id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("UPDATE projects SET name=coalesce($2,name),beta_bounded=coalesce($3,beta_bounded),archived_at=CASE WHEN $4 THEN now() END WHERE id=$1").bind(id).bind(b.name.as_deref().map(name).transpose()?).bind(b.beta_bounded).bind(archive).execute(&mut *tx).await?;
    tx.commit().await?;
    if archive {
        return Ok(Json(json!({"archived":true})));
    }
    Ok(Json(json!(response(&s, id, me.id).await?.0)))
}
async fn archive(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
) -> ApiResult<Json<Vec<db::Project>>> {
    Ok(Json(db::projects_for(&s.db, me.id, true).await?))
}
pub async fn restore(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let r=sqlx::query("UPDATE projects p SET archived_at=NULL WHERE id=$1 AND archived_at IS NOT NULL AND project_role(p,$2) IN ('owner','admin')").bind(id).bind(me.id).execute(&s.db).await?;
    if r.rows_affected() == 0 {
        return Err(denied());
    }
    Ok(StatusCode::NO_CONTENT)
}
pub async fn delete_project(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let r=sqlx::query("DELETE FROM projects p WHERE id=$1 AND project_role(p,$2) IN ('owner','admin') AND NOT EXISTS(SELECT FROM runs WHERE project_id=$1 AND status='running')").bind(id).bind(me.id).execute(&s.db).await?;
    if r.rows_affected() == 0 {
        return Err(bad("Droits insuffisants ou exécution en cours"));
    }
    s.rooms.forget(id).await;
    Ok(StatusCode::NO_CONTENT)
}
