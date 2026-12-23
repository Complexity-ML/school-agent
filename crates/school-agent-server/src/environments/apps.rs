//! Connexion en un clic : Slack, GitHub, Gmail (Google) et Notion.
//! School Agent utilise ses propres applications OAuth (SCHOOL_AGENT_<FOURNISSEUR>_CLIENT_ID / _SECRET) :
//! l'utilisateur clique, accepte chez le fournisseur, et le service apparaît avec ses opérations.
//! Adresse enregistrée : app://fournisseur?compte=…  Secret chiffré : jetons du fournisseur.
use crate::{
    accounts::Account,
    api::{ApiError, ApiResult},
    AppState,
};
use anyhow::{bail, ensure, Context, Result};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Redirect, Response},
    routing::get,
    Extension, Json, Router,
};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::time::Duration;
use uuid::Uuid;

pub struct Spec {
    pub id: &'static str,
    pub label: &'static str,
    env: &'static str,
    authorize: &'static str,
    token: &'static str,
    scope: &'static str,
}

pub const SPECS: [Spec; 4] = [
    Spec {
        id: "slack",
        label: "Slack",
        env: "SCHOOL_AGENT_SLACK",
        authorize: "https://slack.com/oauth/v2/authorize",
        token: "https://slack.com/api/oauth.v2.access",
        scope: "chat:write,chat:write.public,channels:read,channels:history",
    },
    Spec {
        id: "github",
        label: "GitHub",
        env: "SCHOOL_AGENT_GITHUB",
        authorize: "https://github.com/login/oauth/authorize",
        token: "https://github.com/login/oauth/access_token",
        scope: "repo",
    },
    Spec {
        id: "google",
        label: "Gmail",
        env: "SCHOOL_AGENT_GOOGLE",
        authorize: "https://accounts.google.com/o/oauth2/v2/auth",
        token: "https://oauth2.googleapis.com/token",
        scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",
    },
    Spec {
        id: "notion",
        label: "Notion",
        env: "SCHOOL_AGENT_NOTION",
        authorize: "https://api.notion.com/v1/oauth/authorize",
        token: "https://api.notion.com/v1/oauth/token",
        scope: "",
    },
];

fn spec(id: &str) -> Option<&'static Spec> {
    SPECS.iter().find(|s| s.id == id)
}

fn credentials(spec: &Spec) -> Option<(String, String)> {
    crate::accounts::OAuthApp::from_env(spec.env).map(|a| (a.client_id, a.client_secret))
}

/// Tests seulement : tous les appels vont vers un serveur local (exige SCHOOL_AGENT_ALLOW_PRIVATE_SERVICES=1).
fn at(url: &str) -> String {
    match std::env::var("SCHOOL_AGENT_APPS_TEST_BASE") {
        Ok(base) if super::discovery::private_allowed() => {
            let u = reqwest::Url::parse(url).expect("adresse fixe");
            format!("{}/{}{}", base.trim_end_matches('/'), u.host_str().unwrap_or_default(), u.path())
        }
        _ => url.to_string(),
    }
}

fn http() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder().user_agent("School Agent").timeout(Duration::from_secs(20)).build()?)
}

fn callback(s: &AppState, provider: &str) -> String {
    format!("{}/auth/{provider}/callback/service", s.auth.public_url)
}

fn hash(state: &str) -> String {
    Sha256::digest(state.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn router() -> Router<AppState> {
    Router::new().route("/api/apps", get(list)).route("/api/apps/{provider}/start", get(start))
}

/// Retour du fournisseur : public, l'utilisateur est retrouvé par le state enregistré au départ.
pub fn public_router() -> Router<AppState> {
    Router::new().route("/auth/{provider}/callback/service", get(finish))
}

async fn list(State(s): State<AppState>) -> Json<Value> {
    Json(Value::Array(
        SPECS
            .iter()
            .map(|p| json!({"id": p.id, "label": p.label, "ready": credentials(p).is_some(), "callback": callback(&s, p.id)}))
            .collect(),
    ))
}

async fn start(Extension(me): Extension<Account>, State(s): State<AppState>, Path(provider): Path<String>) -> ApiResult<Response> {
    let spec = spec(&provider).ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Fournisseur inconnu".into()))?;
    let (client_id, _) = credentials(spec).ok_or_else(|| {
        ApiError(StatusCode::BAD_REQUEST, format!("{} n'est pas encore activé sur ce serveur", spec.label))
    })?;
    let state = crate::auth::random_token();
    sqlx::query("DELETE FROM app_connect_states WHERE created_at < now() - interval '15 minutes'").execute(&s.db).await?;
    sqlx::query("INSERT INTO app_connect_states(state_hash,user_id,provider) VALUES ($1,$2,$3)")
        .bind(hash(&state))
        .bind(me.id)
        .bind(spec.id)
        .execute(&s.db)
        .await?;
    let redirect = callback(&s, spec.id);
    let mut params = vec![
        ("client_id", client_id.as_str()),
        ("redirect_uri", redirect.as_str()),
        ("response_type", "code"),
        ("state", state.as_str()),
    ];
    match spec.id {
        "google" => params.extend([("scope", spec.scope), ("access_type", "offline"), ("prompt", "consent")]),
        "notion" => params.push(("owner", "user")),
        _ => params.push(("scope", spec.scope)),
    }
    let query = serde_urlencoded::to_string(params).map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Redirect::to(&format!("{}?{query}", at(spec.authorize))).into_response())
}

#[derive(Deserialize)]
struct Back {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

fn back(message: &str) -> Response {
    Redirect::to(&format!("/?app_error={}#/services", crate::auth::urlencode(message))).into_response()
}

async fn finish(State(s): State<AppState>, Path(provider): Path<String>, Query(q): Query<Back>) -> Response {
    let Some(spec) = spec(&provider) else { return back("Fournisseur inconnu") };
    let Some(state) = q.state else { return back("Réponse incomplète") };
    let user: Option<Uuid> = sqlx::query_scalar(
        "DELETE FROM app_connect_states WHERE state_hash=$1 AND provider=$2 AND created_at > now() - interval '15 minutes' RETURNING user_id",
    )
    .bind(hash(&state))
    .bind(spec.id)
    .fetch_optional(&s.db)
    .await
    .ok()
    .flatten();
    let Some(user) = user else { return back("Connexion expirée, recommencez") };
    if q.error.is_some() {
        return back(&format!("Connexion {} annulée", spec.label));
    }
    let Some(code) = q.code else { return back("Réponse incomplète") };
    match connect(&s, spec, user, &code).await {
        Ok(id) => Redirect::to(&format!("/?app_ok={id}#/services")).into_response(),
        Err(e) => {
            tracing::warn!(provider = %provider, error = %e, "connexion d'application");
            back(&format!("La connexion {} a échoué : {e}", spec.label))
        }
    }
}

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Tokens {
    pub access: String,
    #[serde(default)]
    pub refresh: String,
    /// Expiration (secondes Unix), 0 si le jeton n'expire pas.
    #[serde(default)]
    pub expires: i64,
}

async fn exchange(spec: &Spec, form: &[(&str, &str)]) -> Result<Value> {
    let (id, secret) = credentials(spec).context("application non configurée")?;
    let req = http()?.post(at(spec.token)).header("accept", "application/json");
    let req = if spec.id == "notion" {
        let mut body: Map<String, Value> = form.iter().map(|(k, v)| (k.to_string(), json!(v))).collect();
        body.remove("client_id");
        req.basic_auth(id, Some(secret)).json(&body)
    } else {
        let mut all: Vec<(&str, &str)> = form.to_vec();
        all.extend([("client_id", id.as_str()), ("client_secret", secret.as_str())]);
        req.header("content-type", "application/x-www-form-urlencoded").body(serde_urlencoded::to_string(&all)?)
    };
    let res: Value = req.send().await?.json().await?;
    if res.get("ok") == Some(&json!(false)) || res.get("error").is_some() {
        bail!("{}", res.get("error_description").or(res.get("error")).unwrap_or(&res));
    }
    Ok(res)
}

fn tokens(res: &Value, previous_refresh: &str) -> Result<Tokens> {
    let access = res["access_token"].as_str().context("pas de jeton reçu")?.to_string();
    let expires = res["expires_in"].as_i64().map(|s| chrono::Utc::now().timestamp() + s).unwrap_or(0);
    let refresh = res["refresh_token"].as_str().unwrap_or(previous_refresh).to_string();
    Ok(Tokens { access, refresh, expires })
}

async fn connect(s: &AppState, spec: &Spec, user: Uuid, code: &str) -> Result<Uuid> {
    let redirect = callback(s, spec.id);
    let res = exchange(spec, &[("grant_type", "authorization_code"), ("code", code), ("redirect_uri", &redirect)]).await?;
    let tokens = tokens(&res, "")?;
    let account = match spec.id {
        "slack" => res["team"]["name"].as_str().map(str::to_owned),
        "notion" => res["workspace_name"].as_str().map(str::to_owned),
        _ => None,
    };
    let account = match account {
        Some(a) => a,
        None => identity(spec.id, &tokens.access).await.unwrap_or_default(),
    };
    let mut url = reqwest::Url::parse(&format!("app://{}", spec.id))?;
    if !account.is_empty() {
        url.query_pairs_mut().append_pair("compte", &account);
    }
    let name = if account.is_empty() { spec.label.to_string() } else { format!("{} · {account}", spec.label) };
    let sealed = crate::secrets::seal(&serde_json::to_string(&tokens)?)?;
    let id = Uuid::new_v4();
    let r = sqlx::query("INSERT INTO environments(id,name,kind,capabilities,revision,synced_at,owner_id,url,base_url,secret)
        SELECT $1,$2,'app',$3,1,now(),$4,$5,'',$6 WHERE (SELECT count(*) FROM environments WHERE owner_id=$4)<100")
        .bind(id)
        .bind(&name[..name.len().min(120)])
        .bind(sqlx::types::Json(operations(spec.id)))
        .bind(user)
        .bind(url.to_string())
        .bind(sealed)
        .execute(&s.db)
        .await?;
    ensure!(r.rows_affected() == 1, "limite de 100 services atteinte");
    Ok(id)
}

/// Nom du compte connecté (affiché dans Services).
async fn identity(provider: &str, token: &str) -> Result<String> {
    let c = http()?;
    Ok(match provider {
        "github" => api(&c, provider, token, reqwest::Method::GET, "https://api.github.com/user", None).await?["login"]
            .as_str()
            .unwrap_or_default()
            .into(),
        "google" => api(&c, provider, token, reqwest::Method::GET, "https://gmail.googleapis.com/gmail/v1/users/me/profile", None)
            .await?["emailAddress"]
            .as_str()
            .unwrap_or_default()
            .into(),
        _ => String::new(),
    })
}

fn op(id: &str, name: &str, access: &str, description: &str, fields: &[&str]) -> Value {
    json!({"id": id, "kind": "action", "name": name, "access": access, "description": description, "fields": fields})
}

/// Opérations proposées pour chaque application (cartes du canevas).
pub fn operations(provider: &str) -> Value {
    json!(match provider {
        "slack" => vec![
            op("slack:send", "Envoyer un message Slack", "write", "Publie un message dans un canal (nom ou identifiant).", &["canal", "message"]),
            op("slack:channels", "Lister les canaux Slack", "read", "Canaux publics de l’espace.", &[]),
            op("slack:history", "Lire les messages d’un canal", "read", "Derniers messages d’un canal (School Agent doit y être invité).", &["canal", "nombre"]),
        ],
        "github" => vec![
            op("github:repos", "Lister les dépôts GitHub", "read", "Dépôts du compte connecté.", &[]),
            op("github:issues", "Lister les tickets GitHub", "read", "Tickets d’un dépôt (propriétaire/nom).", &["depot", "etat"]),
            op("github:create_issue", "Créer un ticket GitHub", "write", "Ouvre un ticket dans un dépôt.", &["depot", "titre", "texte"]),
            op("github:comment", "Commenter un ticket GitHub", "write", "Ajoute un commentaire à un ticket ou une demande de fusion.", &["depot", "numero", "texte"]),
        ],
        "google" => vec![
            op("gmail:search", "Chercher des emails", "read", "Recherche Gmail (même syntaxe que la barre de recherche).", &["recherche", "nombre"]),
            op("gmail:read", "Lire un email", "read", "Expéditeur, destinataires, objet, date et texte d’un email.", &["id"]),
            op("gmail:send", "Envoyer un email Gmail", "write", "Envoie un email depuis la boîte connectée.", &["a", "objet", "message"]),
        ],
        "notion" => vec![
            op("notion:search", "Chercher dans Notion", "read", "Pages et bases partagées avec School Agent.", &["recherche"]),
            op("notion:query", "Lire une base Notion", "read", "Lignes d’une base (identifiant de la base).", &["base"]),
            op("notion:create", "Ajouter une page dans une base Notion", "write", "Crée une ligne avec un titre et un texte.", &["base", "titre", "texte"]),
        ],
        _ => vec![],
    })
}

async fn api(c: &reqwest::Client, provider: &str, token: &str, method: reqwest::Method, url: &str, body: Option<Value>) -> Result<Value> {
    let mut req = c.request(method, at(url)).bearer_auth(token);
    req = match provider {
        "github" => req.header("accept", "application/vnd.github+json").header("x-github-api-version", "2022-11-28"),
        "notion" => req.header("notion-version", "2022-06-28"),
        _ => req,
    };
    if let Some(b) = body {
        req = req.json(&b);
    }
    let res = req.send().await?;
    let status = res.status();
    let data: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let msg = data["message"].as_str().or(data["error"]["message"].as_str()).unwrap_or(status.as_str()).to_string();
        bail!("{msg}");
    }
    if provider == "slack" && data["ok"] != json!(true) {
        bail!("{}", data["error"].as_str().unwrap_or("refus de Slack"));
    }
    Ok(data)
}

fn text(args: &Map<String, Value>, key: &str) -> Result<String> {
    match args.get(key) {
        Some(Value::String(s)) if !s.trim().is_empty() => Ok(s.clone()),
        Some(Value::Number(n)) => Ok(n.to_string()),
        _ => bail!("Champ « {key} » manquant"),
    }
}
fn number(args: &Map<String, Value>, key: &str, default: u64, max: u64) -> u64 {
    args.get(key)
        .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())))
        .unwrap_or(default)
        .clamp(1, max)
}
fn repo(args: &Map<String, Value>) -> Result<String> {
    let r = text(args, "depot")?;
    let r = r.trim().trim_start_matches("https://github.com/").trim_end_matches('/');
    ensure!(
        r.split('/').count() == 2 && r.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c)) && !r.contains(".."),
        "Dépôt attendu : propriétaire/nom"
    );
    Ok(r.to_string())
}
fn plain_id(s: &str) -> Result<String> {
    let id = s.trim().replace('-', "");
    ensure!(!id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric()), "Identifiant invalide");
    Ok(id)
}

/// Exécute une opération, en renouvelant le jeton s'il a expiré (Google).
pub async fn call(db: &PgPool, source_id: &str, url: &str, token: &str, op: &str, args: Map<String, Value>) -> Result<Value> {
    let provider = reqwest::Url::parse(url)?.host_str().unwrap_or_default().to_string();
    let spec = spec(&provider).context("Application inconnue")?;
    let mut tokens: Tokens = serde_json::from_str(token).context("Jetons illisibles")?;
    if tokens.expires > 0 && tokens.expires < chrono::Utc::now().timestamp() + 60 {
        ensure!(!tokens.refresh.is_empty(), "Connexion expirée : reconnectez {}", spec.label);
        let res = exchange(spec, &[("grant_type", "refresh_token"), ("refresh_token", &tokens.refresh)]).await?;
        tokens = self::tokens(&res, &tokens.refresh)?;
        sqlx::query("UPDATE environments SET secret=$2 WHERE id=$1")
            .bind(Uuid::parse_str(source_id)?)
            .bind(crate::secrets::seal(&serde_json::to_string(&tokens)?)?)
            .execute(db)
            .await?;
    }
    run(&provider, &tokens.access, op, &args).await
}

async fn run(provider: &str, t: &str, op: &str, a: &Map<String, Value>) -> Result<Value> {
    use reqwest::Method as M;
    let c = http()?;
    let get = |url: String| {
        let c = c.clone();
        async move { api(&c, provider, t, M::GET, &url, None).await }
    };
    let post = |url: String, body: Value| {
        let c = c.clone();
        async move { api(&c, provider, t, M::POST, &url, Some(body)).await }
    };
    Ok(match op {
        "slack:send" => {
            let r = post("https://slack.com/api/chat.postMessage".into(), json!({"channel": text(a, "canal")?.trim_start_matches('#'), "text": text(a, "message")?})).await?;
            json!({"envoye": true, "canal": r["channel"], "horodatage": r["ts"]})
        }
        "slack:channels" => {
            let r = get("https://slack.com/api/conversations.list?limit=200&exclude_archived=true".into()).await?;
            json!(r["channels"].as_array().into_iter().flatten().map(|c| json!({"id": c["id"], "nom": c["name"], "membres": c["num_members"]})).collect::<Vec<_>>())
        }
        "slack:history" => {
            let q = serde_urlencoded::to_string([("channel", text(a, "canal")?), ("limit", number(a, "nombre", 20, 200).to_string())])?;
            let r = get(format!("https://slack.com/api/conversations.history?{q}")).await?;
            json!(r["messages"].as_array().into_iter().flatten().map(|m| json!({"auteur": m["user"], "texte": m["text"], "horodatage": m["ts"]})).collect::<Vec<_>>())
        }
        "github:repos" => {
            let r = get("https://api.github.com/user/repos?per_page=100&sort=updated".into()).await?;
            json!(r.as_array().into_iter().flatten().map(|x| json!({"depot": x["full_name"], "prive": x["private"], "description": x["description"], "adresse": x["html_url"]})).collect::<Vec<_>>())
        }
        "github:issues" => {
            let state = match a.get("etat").and_then(Value::as_str) {
                Some("fermé" | "ferme" | "closed") => "closed",
                Some("tous" | "all") => "all",
                _ => "open",
            };
            let r = get(format!("https://api.github.com/repos/{}/issues?state={state}&per_page=100", repo(a)?)).await?;
            json!(r.as_array().into_iter().flatten().map(|x| json!({"numero": x["number"], "titre": x["title"], "etat": x["state"], "auteur": x["user"]["login"], "adresse": x["html_url"]})).collect::<Vec<_>>())
        }
        "github:create_issue" => {
            let r = post(format!("https://api.github.com/repos/{}/issues", repo(a)?), json!({"title": text(a, "titre")?, "body": a.get("texte").and_then(Value::as_str).unwrap_or("")})).await?;
            json!({"numero": r["number"], "adresse": r["html_url"]})
        }
        "github:comment" => {
            let n = number(a, "numero", 0, u64::MAX);
            ensure!(n > 0, "Numéro de ticket manquant");
            let r = post(format!("https://api.github.com/repos/{}/issues/{n}/comments", repo(a)?), json!({"body": text(a, "texte")?})).await?;
            json!({"adresse": r["html_url"]})
        }
        "gmail:search" => {
            let q = serde_urlencoded::to_string([("q", a.get("recherche").and_then(Value::as_str).unwrap_or("").to_string()), ("maxResults", number(a, "nombre", 10, 50).to_string())])?;
            let r = get(format!("https://gmail.googleapis.com/gmail/v1/users/me/messages?{q}")).await?;
            let mut out = vec![];
            for m in r["messages"].as_array().into_iter().flatten() {
                let id = m["id"].as_str().unwrap_or_default();
                let full = get(format!("https://gmail.googleapis.com/gmail/v1/users/me/messages/{id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date")).await?;
                let mut row = headers(&full);
                row.insert("id".into(), json!(id));
                row.insert("extrait".into(), full["snippet"].clone());
                out.push(Value::Object(row));
            }
            json!(out)
        }
        "gmail:read" => {
            let id = plain_id(&text(a, "id")?)?;
            let full = get(format!("https://gmail.googleapis.com/gmail/v1/users/me/messages/{id}?format=full")).await?;
            let mut row = headers(&full);
            row.insert("id".into(), json!(id));
            row.insert("texte".into(), json!(body_text(&full["payload"]).unwrap_or_else(|| full["snippet"].as_str().unwrap_or("").to_string())));
            Value::Object(row)
        }
        "gmail:send" => {
            let raw = raw_email(&text(a, "a")?, &text(a, "objet")?, a.get("message").and_then(Value::as_str).unwrap_or(""))?;
            let r = post("https://gmail.googleapis.com/gmail/v1/users/me/messages/send".into(), json!({"raw": raw})).await?;
            json!({"envoye": true, "id": r["id"]})
        }
        "notion:search" => {
            let r = post("https://api.notion.com/v1/search".into(), json!({"query": a.get("recherche").and_then(Value::as_str).unwrap_or(""), "page_size": 50})).await?;
            json!(r["results"].as_array().into_iter().flatten().map(|x| json!({"id": x["id"], "type": x["object"], "titre": title(x), "adresse": x["url"]})).collect::<Vec<_>>())
        }
        "notion:query" => {
            let r = post(format!("https://api.notion.com/v1/databases/{}/query", plain_id(&text(a, "base")?)?), json!({"page_size": 100})).await?;
            json!(r["results"].as_array().into_iter().flatten().map(row).collect::<Vec<_>>())
        }
        "notion:create" => {
            let base = plain_id(&text(a, "base")?)?;
            let db = get(format!("https://api.notion.com/v1/databases/{base}")).await?;
            let title_prop = db["properties"]
                .as_object()
                .and_then(|p| p.iter().find(|(_, v)| v["type"] == "title").map(|(k, _)| k.clone()))
                .context("Base sans colonne titre")?;
            let mut page = json!({"parent": {"database_id": base}, "properties": {title_prop: {"title": [{"text": {"content": text(a, "titre")?}}]}}});
            if let Some(t) = a.get("texte").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                let chunks: Vec<String> = t.chars().collect::<Vec<_>>().chunks(1900).map(|c| c.iter().collect()).collect();
                page["children"] = json!(chunks.iter().take(50).map(|c| json!({"object": "block", "type": "paragraph", "paragraph": {"rich_text": [{"type": "text", "text": {"content": c}}]}})).collect::<Vec<_>>());
            }
            let r = post("https://api.notion.com/v1/pages".into(), page).await?;
            json!({"id": r["id"], "adresse": r["url"]})
        }
        _ => bail!("Opération inconnue"),
    })
}

fn headers(msg: &Value) -> Map<String, Value> {
    let mut row = Map::new();
    for h in msg["payload"]["headers"].as_array().into_iter().flatten() {
        let key = match h["name"].as_str().unwrap_or_default().to_ascii_lowercase().as_str() {
            "from" => "de",
            "to" => "a",
            "subject" => "objet",
            "date" => "date",
            _ => continue,
        };
        row.insert(key.into(), h["value"].clone());
    }
    row
}

fn body_text(part: &Value) -> Option<String> {
    if part["mimeType"] == "text/plain" {
        let data = part["body"]["data"].as_str()?;
        let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(data.trim_end_matches('=')).ok()?;
        return Some(String::from_utf8_lossy(&bytes).chars().take(20_000).collect());
    }
    part["parts"].as_array()?.iter().find_map(body_text)
}

fn raw_email(to: &str, subject: &str, body: &str) -> Result<String> {
    use lettre::message::{header::ContentType, Mailbox, Message};
    let mut m = Message::builder().from("me@localhost".parse::<Mailbox>()?).subject(subject);
    for addr in to.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()) {
        m = m.to(addr.parse::<Mailbox>().with_context(|| format!("Adresse invalide : {addr}"))?);
    }
    let email = m.header(ContentType::TEXT_PLAIN).body(body.to_string())?;
    // Gmail remplace l'expéditeur par la boîte connectée.
    let text = String::from_utf8(email.formatted())?.replace("From: me@localhost\r\n", "");
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(text))
}

fn plain(rich: &Value) -> String {
    rich.as_array().into_iter().flatten().filter_map(|t| t["plain_text"].as_str()).collect()
}

fn title(item: &Value) -> String {
    if let Some(t) = item.get("title") {
        return plain(t);
    }
    item["properties"]
        .as_object()
        .and_then(|p| p.values().find(|v| v["type"] == "title"))
        .map(|v| plain(&v["title"]))
        .unwrap_or_default()
}

/// Une ligne de base Notion, colonnes simplifiées en texte, nombre, date ou case.
fn row(page: &Value) -> Value {
    let mut out = Map::new();
    out.insert("id".into(), page["id"].clone());
    for (k, v) in page["properties"].as_object().into_iter().flatten() {
        let ty = v["type"].as_str().unwrap_or_default();
        let val = match ty {
            "title" | "rich_text" => json!(plain(&v[ty])),
            "number" | "checkbox" | "url" | "email" | "phone_number" => v[ty].clone(),
            "select" | "status" => v[ty]["name"].clone(),
            "multi_select" => json!(v[ty].as_array().into_iter().flatten().filter_map(|o| o["name"].as_str()).collect::<Vec<_>>()),
            "date" => v[ty]["start"].clone(),
            _ => continue,
        };
        out.insert(k.clone(), val);
    }
    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_provider_has_operations() {
        for s in &SPECS {
            let ops = operations(s.id);
            assert!(ops.as_array().is_some_and(|a| a.len() >= 3), "{}", s.id);
            assert!(ops.as_array().unwrap().iter().any(|o| o["access"] == "write"));
        }
    }
    #[test]
    fn inputs_are_checked() {
        let a = |v: Value| v.as_object().unwrap().clone();
        assert_eq!(repo(&a(json!({"depot": "https://github.com/acme/site/"}))).unwrap(), "acme/site");
        assert!(repo(&a(json!({"depot": "acme/../x"}))).is_err());
        assert!(repo(&a(json!({"depot": "acme"}))).is_err());
        assert_eq!(plain_id("1a2b-3c").unwrap(), "1a2b3c");
        assert!(plain_id("../x").is_err());
        let raw = raw_email("a@exemple.fr, b@exemple.fr", "Objet é", "Bonjour").unwrap();
        let text = String::from_utf8(base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(raw).unwrap()).unwrap();
        assert!(text.contains("To: a@exemple.fr, b@exemple.fr") && !text.contains("From:"));
    }
}
