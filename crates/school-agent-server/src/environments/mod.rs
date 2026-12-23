//! Registre commun à l'instance. Aucune dépendance au canevas ou à Temporal.
pub mod apps;
pub mod database;
pub mod discovery;
pub mod files;
pub mod infra;
pub mod mail;
pub mod palette;
use crate::accounts::Account;
use crate::{
    api::{ApiError, ApiResult},
    AppState,
};
use axum::Extension;
use axum::{
    extract::{DefaultBodyLimit, Path, State},
    http::StatusCode,
    routing::{get, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgPool, Row};
use std::time::Duration;
use uuid::Uuid;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/projects/{id}/palette", get(palette::list))
        .route("/api/sources/{key}", put(push))
        .route("/api/environments", get(list).post(import))
        .route(
            "/api/environments/{id}",
            get(detail).put(replace).delete(remove),
        )
        .route(
            "/api/projects/{project}/environments/{id}",
            put(link).delete(unlink),
        )
        .layer(DefaultBodyLimit::max(2_097_152))
}

fn missing() -> ApiError {
    ApiError(StatusCode::NOT_FOUND, "Service introuvable".into())
}
pub async fn registry(db: &PgPool, user: Uuid) -> Result<Value, sqlx::Error> {
    let rows=sqlx::query("SELECT id,name,kind,url,secret IS NOT NULL AS has_key,auth,owns_environment(e,$1) AS owned,source_key IS NOT NULL AS managed,revision,synced_at,error,jsonb_array_length(capabilities) AS total,
    ARRAY(SELECT project_id FROM project_environments JOIN projects p ON p.id=project_id WHERE environment_id=e.id AND p.archived_at IS NULL AND project_role(p,$1) IS NOT NULL) AS projects FROM environments e WHERE sees_environment(e,$1) ORDER BY name,id").bind(user)
        .fetch_all(db).await?;
    let data:Vec<_>=rows.iter().map(|r|json!({
        "id":r.get::<Uuid,_>("id"),"name":r.get::<String,_>("name"),"kind":r.get::<String,_>("kind"),
        "owned":r.get::<bool,_>("owned"),"url":r.get::<Option<String>,_>("url"),"hasKey":r.get::<bool,_>("has_key"),"auth":r.get::<Option<Value>,_>("auth"),"managed":r.get::<bool,_>("managed"),"revision":r.get::<i64,_>("revision"),
        "syncedAt":r.get::<Option<chrono::DateTime<chrono::Utc>>,_>("synced_at"),
        "error":r.get::<Option<String>,_>("error"),"total":r.get::<i32,_>("total"),"projects":r.get::<Vec<Uuid>,_>("projects")
    })).collect();
    Ok(Value::Array(data))
}
async fn list(
    Extension(me): Extension<Account>,
    State(s): State<AppState>,
) -> ApiResult<Json<Value>> {
    Ok(Json(registry(&s.db, me.id).await?))
}

pub async fn capabilities(db: &PgPool, user: Uuid, id: Uuid) -> ApiResult<Value> {
    let value: Option<sqlx::types::Json<Value>> = sqlx::query_scalar(
        "SELECT capabilities FROM environments e WHERE id=$1 AND sees_environment(e,$2)",
    )
    .bind(id)
    .bind(user)
    .fetch_optional(db)
    .await?;
    Ok(value.ok_or_else(missing)?.0)
}
async fn detail(
    Extension(me): Extension<Account>,
    State(s): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    Ok(Json(capabilities(&s.db, me.id, id).await?))
}

#[derive(Deserialize)]
pub struct Import {
    pub name: String,
    pub document: Value,
}
fn validate(body: &Import) -> ApiResult<(&str, Value)> {
    if body.name.trim().is_empty() || body.name.len() > 120 {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "Nom requis (120 octets maximum)".into(),
        ));
    }
    let kind = if body.document.get("openapi").is_some() {
        "openapi"
    } else {
        "manifest"
    };
    let data = discovery::parse(kind, &body.document)
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok((kind, data))
}
pub async fn import(
    Extension(me): Extension<Account>,
    State(s): State<AppState>,
    Json(body): Json<Import>,
) -> ApiResult<Json<Value>> {
    let (kind, data) = validate(&body)?;
    let id = Uuid::new_v4();
    let result=sqlx::query("INSERT INTO environments(id,name,kind,capabilities,revision,synced_at,owner_id) SELECT $1,$2,$3,$4,1,now(),$5 WHERE (SELECT count(*) FROM environments WHERE owner_id=$5)<100")
        .bind(id).bind(body.name.trim()).bind(kind).bind(sqlx::types::Json(data)).bind(me.id).execute(&s.db).await?;
    if result.rows_affected() == 0 {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Limite de 100 imports atteinte".into(),
        ));
    }
    Ok(Json(json!({"id":id})))
}

pub async fn replace(
    Extension(me): Extension<Account>,
    State(s): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<Import>,
) -> ApiResult<StatusCode> {
    let (kind, data) = validate(&body)?;
    let result=sqlx::query("UPDATE environments SET name=$2,kind=$3,capabilities=$4,revision=revision+1,synced_at=now() WHERE id=$1 AND source_key IS NULL AND owns_environment(environments,$5)")
        .bind(id).bind(body.name.trim()).bind(kind).bind(sqlx::types::Json(data)).bind(me.id).execute(&s.db).await?;
    if result.rows_affected() == 0 {
        return Err(missing());
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn remove(
    Extension(me): Extension<Account>,
    State(s): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let result = sqlx::query("DELETE FROM environments WHERE id=$1 AND source_key IS NULL AND owns_environment(environments,$2)").bind(id).bind(me.id)
        .execute(&s.db)
        .await?;
    if result.rows_affected() == 0 {
        return Err(missing());
    }
    Ok(StatusCode::NO_CONTENT)
}
pub async fn link(
    Extension(me): Extension<Account>,
    State(s): State<AppState>,
    Path((project, id)): Path<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    if crate::db::get_project(&s.db, project).await?.is_none() {
        return Err(ApiError(StatusCode::NOT_FOUND, "Projet introuvable".into()));
    }
    let result=sqlx::query("INSERT INTO project_environments(project_id,environment_id) SELECT $1,id FROM environments WHERE id=$2 AND owns_environment(environments,$3) ON CONFLICT DO NOTHING").bind(project).bind(id).bind(me.id).execute(&s.db).await?;
    if result.rows_affected() == 0 {
        return Err(missing());
    }
    Ok(StatusCode::NO_CONTENT)
}
pub async fn unlink(
    State(s): State<AppState>,
    Path((project, id)): Path<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    sqlx::query("DELETE FROM project_environments WHERE project_id=$1 AND environment_id=$2")
        .bind(project)
        .bind(id)
        .execute(&s.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn update(db: &PgPool, source: &discovery::Source) -> Result<(), sqlx::Error> {
    let result = tokio::time::timeout(Duration::from_secs(30), discovery::fetch(source)).await;
    let data = result.ok().and_then(Result::ok);
    let base = data.as_ref().map(|d| d.1.clone());
    persist(db, source, data.map(|d| d.0)).await?;
    if let Some(base) = base {
        sqlx::query("UPDATE environments SET base_url=$2 WHERE source_key=$1")
            .bind(&source.id)
            .bind(base)
            .execute(db)
            .await?;
    }
    Ok(())
}

async fn push(
    State(s): State<AppState>,
    Path(key): Path<String>,
    headers: axum::http::HeaderMap,
    Json(document): Json<Value>,
) -> ApiResult<StatusCode> {
    use subtle::ConstantTimeEq;
    let auth = headers
        .get("authorization")
        .map(|v| v.as_bytes())
        .unwrap_or_default();
    let source = sources()?
        .into_iter()
        .find(|src| {
            src.kind == "push"
                && src.id == key
                && !src.token.is_empty()
                && bool::from(auth.ct_eq(format!("Bearer {}", src.token).as_bytes()))
        })
        .ok_or_else(|| ApiError(StatusCode::UNAUTHORIZED, "Source ou jeton invalide".into()))?;
    let data = discovery::parse("manifest", &document)
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
    persist(&s.db, &source, Some(data)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn persist(
    db: &PgPool,
    source: &discovery::Source,
    items: Option<Value>,
) -> Result<(), sqlx::Error> {
    let data = items.map(sqlx::types::Json);
    let error = data.is_none().then_some("Synchronisation impossible. Vérifiez le format, la connexion et les autorisations côté serveur.");
    sqlx::query("INSERT INTO environments AS e(id,source_key,name,kind,capabilities,revision,synced_at,error)
      VALUES($1,$2,$3,$4,coalesce($5::jsonb,'[]'::jsonb),CASE WHEN $5 IS NULL THEN 0 ELSE 1 END,CASE WHEN $5 IS NULL THEN NULL ELSE now() END,$6)
      ON CONFLICT(source_key) DO UPDATE SET name=$3,kind=$4,error=$6,
        capabilities=coalesce($5,e.capabilities),synced_at=coalesce(excluded.synced_at,e.synced_at),
        revision=e.revision+CASE WHEN $5 IS NOT NULL AND (e.synced_at IS NULL OR e.capabilities<>$5) THEN 1 ELSE 0 END")
      .bind(Uuid::new_v4()).bind(&source.id).bind(&source.name).bind(&source.kind).bind(data).bind(error).execute(db).await?;
    Ok(())
}

pub fn sources() -> anyhow::Result<Vec<discovery::Source>> {
    let raw = std::env::var("SCHOOL_AGENT_SOURCES_JSON").unwrap_or_default();
    let sources: Vec<discovery::Source> = if raw.trim().is_empty() {
        Vec::new()
    } else {
        serde_json::from_str(&raw).map_err(|_| anyhow::anyhow!("SCHOOL_AGENT_SOURCES_JSON invalide"))?
    };
    Ok(sources)
}

pub async fn start(db: PgPool) -> anyhow::Result<()> {
    let sources = sources()?;
    let mut ids = std::collections::BTreeSet::new();
    for source in &sources {
        anyhow::ensure!(
            !source.id.trim().is_empty()
                && !source.name.trim().is_empty()
                && ids.insert(source.id.clone())
                && (matches!(source.kind.as_str(), "openapi" | "manifest" | "mcp")
                    || (source.kind == "push" && !source.token.is_empty())),
            "Source incorrecte ou identifiant en double"
        );
    }
    sqlx::query("UPDATE environments SET error='Source désactivée sur le serveur' WHERE source_key IS NOT NULL AND NOT(source_key = ANY($1))").bind(ids.into_iter().collect::<Vec<_>>()).execute(&db).await?;
    for source in sources {
        if source.kind == "push" {
            continue;
        }
        let db = db.clone();
        tokio::spawn(async move {
            loop {
                if update(&db, &source).await.is_err() {
                    tracing::warn!("Échec d’écriture du registre des environnements");
                }
                tokio::time::sleep(Duration::from_secs(300)).await;
            }
        });
    }
    Ok(())
}
