//! Services ajoutés depuis l'interface : une API (OpenAPI), un serveur MCP ou une base de données, avec sa clé.
//! La clé est chiffrée en base et n'est jamais renvoyée au navigateur.
use crate::{
    accounts::Account,
    api::{ApiError, ApiResult},
    environments::discovery::{self, Source},
    AppState,
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::post,
    Extension, Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgPool, Row};
use std::time::Duration;
use uuid::Uuid;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/services", post(connect))
        .route("/api/services/{id}/refresh", post(refresh))
        .route("/api/services/{id}/infra", axum::routing::get(infra_code).put(set_infra_code))
}

#[derive(Deserialize)]
pub struct Connect {
    pub name: String,
    /// « openapi », « mcp », « postgres » ou « mysql » (MySQL et MariaDB).
    pub kind: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub token: String,
    /// Bases de données : hôte, port, base et utilisateur. Le mot de passe va dans token.
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub user: String,
    /// Envoi d'emails : expéditeur et sécurité (« starttls » ou « tls »).
    #[serde(default)]
    pub from: String,
    #[serde(default)]
    pub tls: String,
    /// Stockage de fichiers : adresse du stockage, compartiment et région. La clé d'accès va dans user.
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub bucket: String,
    #[serde(default)]
    pub region: String,
    /// Infra cloud : fournisseur (« ovh », « aws », « scaleway »), ses clés et le code OpenTofu.
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub keys: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    pub code: String,
    /// Applications en ligne et serveurs MCP : comment envoyer la clé.
    #[serde(default)]
    pub auth: discovery::Auth,
}

fn bad(e: impl ToString) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, e.to_string())
}

async fn discover(source: &Source) -> ApiResult<(Value, String, Option<discovery::Auth>)> {
    // L'infra cloud télécharge son fournisseur au premier passage : délai plus long.
    let limit = if source.kind == "cloud" { 300 } else { 30 };
    tokio::time::timeout(Duration::from_secs(limit), discovery::fetch_full(source))
        .await
        .map_err(|_| bad(format!("Le service ne répond pas ({limit} s)")))?
        .map_err(|e| bad(format!("Connexion impossible : {e}")))
}

async fn connect(
    Extension(me): Extension<Account>,
    State(s): State<AppState>,
    Json(body): Json<Connect>,
) -> ApiResult<Json<Value>> {
    let name = body.name.trim();
    if name.is_empty() || name.len() > 120 {
        return Err(bad("Nom requis (120 caractères maximum)"));
    }
    if !matches!(body.kind.as_str(), "openapi" | "mcp" | "postgres" | "mysql" | "smtp" | "s3" | "cloud") {
        return Err(bad("Type de service inconnu"));
    }
    use crate::environments::{database, files, infra, mail};
    // Ces services ont leur propre identification : le mot de passe ou la clé secrète va dans token.
    let database = database::is_database(&body.kind) || matches!(body.kind.as_str(), "smtp" | "s3" | "cloud");
    let url = match body.kind.as_str() {
        "smtp" => mail::address(&body.host, body.port, &body.user, &body.from, if body.tls.is_empty() { "starttls" } else { &body.tls }),
        "s3" => files::address(&body.endpoint, &body.bucket, &body.region, &body.user),
        "cloud" => infra::address(&body.provider, &body.region),
        _ if database => database::address(&body.kind, &body.host, body.port, &body.database, &body.user),
        _ => Ok(body.url.trim().to_string()),
    }
    .map_err(bad)?;
    // Un mot de passe peut commencer ou finir par une espace : on le garde tel quel.
    let token = match body.kind.as_str() {
        "cloud" => infra::secret(&body.provider, &body.keys, &body.code).map_err(bad)?,
        _ if database => body.token.clone(),
        _ => body.token.trim().to_string(),
    };
    let mut source = Source {
        id: String::new(),
        name: name.into(),
        kind: body.kind.clone(),
        url,
        token: token.clone(),
        base: String::new(),
        auth: if database { Default::default() } else { body.auth.clone() },
    };
    // « auto » : le document est lu sans mode imposé, puis on garde celui qu'il déclare.
    let auto = source.auth.mode == "auto";
    if auto {
        source.auth = Default::default();
    }
    source.auth.check().map_err(bad)?;
    let (data, base, declared) = discover(&source).await?;
    if auto {
        source.auth = declared.unwrap_or_default();
    }
    let secret = if token.is_empty() {
        None
    } else {
        Some(crate::secrets::seal(&token).map_err(bad)?)
    };
    let id = Uuid::new_v4();
    let r = sqlx::query("INSERT INTO environments(id,name,kind,capabilities,revision,synced_at,owner_id,url,base_url,secret,auth)
        SELECT $1,$2,$3,$4,1,now(),$5,$6,$7,$8,$9 WHERE (SELECT count(*) FROM environments WHERE owner_id=$5)<100")
        .bind(id).bind(name).bind(&body.kind).bind(sqlx::types::Json(&data)).bind(me.id)
        .bind(&source.url).bind(&base).bind(secret).bind(sqlx::types::Json(&source.auth))
        .execute(&s.db).await?;
    if r.rows_affected() == 0 {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Limite de 100 services atteinte".into(),
        ));
    }
    Ok(Json(
        json!({"id": id, "total": data.as_array().map_or(0, Vec::len), "auth": source.auth}),
    ))
}

async fn refresh(
    Extension(me): Extension<Account>,
    State(s): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let owned: bool = sqlx::query_scalar(
        "SELECT owns_environment(e,$2) FROM environments e WHERE id=$1 AND url IS NOT NULL",
    )
    .bind(id)
    .bind(me.id)
    .fetch_optional(&s.db)
    .await?
    .unwrap_or(false);
    let source = match source_of(&s.db, id).await.map_err(bad)? {
        Some(src) if owned => src,
        _ => {
            return Err(ApiError(
                StatusCode::NOT_FOUND,
                "Service introuvable".into(),
            ))
        }
    };
    match discover(&source).await {
        Ok((data, base, _)) => {
            sqlx::query("UPDATE environments SET capabilities=$2,base_url=$3,error=NULL,synced_at=now(),revision=revision+CASE WHEN capabilities<>$2 THEN 1 ELSE 0 END WHERE id=$1")
                .bind(id).bind(sqlx::types::Json(data)).bind(base).execute(&s.db).await?;
            Ok(StatusCode::NO_CONTENT)
        }
        Err(e) => {
            sqlx::query("UPDATE environments SET error=$2 WHERE id=$1")
                .bind(id)
                .bind(&e.1)
                .execute(&s.db)
                .await?;
            Err(e)
        }
    }
}

/// Le service à appeler pour un registre : ajouté depuis l'interface (adresse + clé en base)
/// ou configuré sur le serveur (SCHOOL_AGENT_SOURCES_JSON).
pub async fn source_of(db: &PgPool, id: Uuid) -> anyhow::Result<Option<Source>> {
    let Some(row) = sqlx::query(
        "SELECT name,kind,url,base_url,secret,source_key,auth FROM environments WHERE id=$1",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    else {
        return Ok(None);
    };
    if let Some(key) = row.get::<Option<String>, _>("source_key") {
        return Ok(crate::environments::sources()?
            .into_iter()
            .find(|s| s.id == key));
    }
    let Some(url) = row.get::<Option<String>, _>("url") else {
        return Ok(None);
    };
    let token = match row.get::<Option<Vec<u8>>, _>("secret") {
        Some(sealed) => crate::secrets::open(&sealed)?,
        None => String::new(),
    };
    Ok(Some(Source {
        id: id.to_string(),
        name: row.get("name"),
        kind: row.get("kind"),
        url,
        token,
        base: row.get::<Option<String>, _>("base_url").unwrap_or_default(),
        auth: row
            .get::<Option<sqlx::types::Json<discovery::Auth>>, _>("auth")
            .map(|j| j.0)
            .unwrap_or_default(),
    }))
}

/// Code de l'infra d'un service cloud (propriétaire seulement).
async fn owned_cloud(db: &PgPool, id: Uuid, me: &Account) -> ApiResult<Source> {
    let owned: bool = sqlx::query_scalar("SELECT owns_environment(e,$2) FROM environments e WHERE id=$1 AND kind='cloud'")
        .bind(id)
        .bind(me.id)
        .fetch_optional(db)
        .await?
        .unwrap_or(false);
    match source_of(db, id).await.map_err(bad)? {
        Some(src) if owned => Ok(src),
        _ => Err(ApiError(StatusCode::NOT_FOUND, "Service introuvable".into())),
    }
}

async fn infra_code(
    Extension(me): Extension<Account>,
    State(s): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let src = owned_cloud(&s.db, id, &me).await?;
    let secret: crate::environments::infra::Secret = serde_json::from_str(&src.token).map_err(bad)?;
    Ok(Json(json!({"code": secret.code})))
}

#[derive(Deserialize)]
struct InfraCode {
    code: String,
}

/// Remplace le code puis relit les opérations (les variables deviennent des champs).
async fn set_infra_code(
    Extension(me): Extension<Account>,
    State(s): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<InfraCode>,
) -> ApiResult<Json<Value>> {
    let mut src = owned_cloud(&s.db, id, &me).await?;
    let mut secret: crate::environments::infra::Secret = serde_json::from_str(&src.token).map_err(bad)?;
    let provider = reqwest::Url::parse(&src.url).ok().and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_default();
    crate::environments::infra::check_code(&provider, &body.code).map_err(bad)?;
    secret.code = body.code;
    src.token = serde_json::to_string(&secret).map_err(bad)?;
    let (data, _, _) = discover(&src).await?;
    let sealed = crate::secrets::seal(&src.token).map_err(bad)?;
    sqlx::query("UPDATE environments SET secret=$2,capabilities=$3,error=NULL,synced_at=now(),revision=revision+CASE WHEN capabilities<>$3 THEN 1 ELSE 0 END WHERE id=$1")
        .bind(id)
        .bind(sealed)
        .bind(sqlx::types::Json(&data))
        .execute(&s.db)
        .await?;
    Ok(Json(json!({"total": data.as_array().map_or(0, Vec::len)})))
}
