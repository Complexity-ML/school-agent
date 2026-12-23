//! Comptes School Agent et serveur d'autorisation OAuth 2.1 pour le connecteur MCP.
//!
//! Claude et ChatGPT ajoutent School Agent comme connecteur personnalisé : ils découvrent ce
//! serveur par les métadonnées RFC 9728 / RFC 8414, s'enregistrent eux-mêmes (RFC 7591),
//! puis l'utilisateur se connecte à son compte School Agent et autorise l'accès (code + PKCE S256).
//! Aucune clé API de modèle : c'est l'abonnement Claude ou ChatGPT de l'utilisateur qui
//! fait tourner le modèle, School Agent ne fournit que les outils.

use argon2::Argon2;
use axum::extract::{Query, Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware::Next;
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Form, Json, Router};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::AppState;

pub const SCOPE: &str = "school-agent";
const ACCESS_SECS: i64 = 3600;
const REFRESH_DAYS: i64 = 30;

/// Utilisateur authentifié d'un appel MCP, posé dans les extensions de la requête.
#[derive(Debug, Clone)]
pub struct McpUser {
    pub id: Uuid,
    pub email: String,
    pub client: String,
    pub can_edit: bool,
    pub can_manage: bool,
    pub can_bounds: bool,
}

/// Réglages publics : l'URL par laquelle Claude et ChatGPT joignent ce serveur (HTTPS en production).
#[derive(Debug, Clone)]
pub struct AuthConfig {
    pub public_url: String,
    /// Si défini, la création de compte demande ce code d'invitation.
    pub invite_code: Option<String>,
    /// Connexion « avec Google » / « avec GitHub » de l'interface (identifiants OAuth de l'exploitant).
    pub google: Option<crate::accounts::OAuthApp>,
    pub github: Option<crate::accounts::OAuthApp>,
}

impl AuthConfig {
    pub fn from_env() -> Self {
        let public_url = std::env::var("SCHOOL_AGENT_PUBLIC_URL").unwrap_or_else(|_| "http://localhost:8080".into());
        let invite_code = std::env::var("SCHOOL_AGENT_INVITE_CODE").ok().filter(|s| !s.trim().is_empty());
        AuthConfig {
            public_url: public_url.trim_end_matches('/').to_string(),
            invite_code,
            google: crate::accounts::OAuthApp::from_env("SCHOOL_AGENT_GOOGLE"),
            github: crate::accounts::OAuthApp::from_env("SCHOOL_AGENT_GITHUB"),
        }
    }
    pub fn mcp_url(&self) -> String {
        format!("{}/mcp", self.public_url)
    }
    fn resource_metadata_url(&self) -> String {
        format!("{}/.well-known/oauth-protected-resource", self.public_url)
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/.well-known/oauth-protected-resource", get(protected_resource))
        .route("/.well-known/oauth-protected-resource/mcp", get(protected_resource))
        .route("/.well-known/oauth-authorization-server", get(authorization_server))
        .route("/.well-known/oauth-authorization-server/mcp", get(authorization_server))
        .route("/oauth/register", post(register))
        .route("/oauth/authorize", get(authorize_page).post(authorize_submit))
        .route("/oauth/token", post(token))
}

// ------------------------------------------------------------------ utilitaires

pub fn random_token() -> String {
    URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>())
}

pub fn sha256_hex(s: &str) -> String {
    Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Hash Argon2id : `sel$hash` en base64. Paramètres par défaut de la crate (Argon2id v19).
pub fn hash_password(password: &str) -> anyhow::Result<String> {
    let salt: [u8; 16] = rand::random();
    let mut out = [0u8; 32];
    Argon2::default().hash_password_into(password.as_bytes(), &salt, &mut out).map_err(|e| anyhow::anyhow!("argon2 : {e}"))?;
    Ok(format!("{}${}", STANDARD.encode(salt), STANDARD.encode(out)))
}

pub fn verify_password(password: &str, stored: &str) -> bool {
    let Some((salt, hash)) = stored.split_once('$') else { return false };
    let (Ok(salt), Ok(hash)) = (STANDARD.decode(salt), STANDARD.decode(hash)) else { return false };
    let mut out = vec![0u8; hash.len()];
    if Argon2::default().hash_password_into(password.as_bytes(), &salt, &mut out).is_err() {
        return false;
    }
    // Comparaison en temps constant.
    out.len() == hash.len() && out.iter().zip(&hash).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

/// Redirections acceptées : HTTPS, ou boucle locale HTTP (clients natifs comme Claude Code).
fn is_loopback(uri: &str) -> bool {
    uri.starts_with("http://localhost") || uri.starts_with("http://127.0.0.1") || uri.starts_with("http://[::1]")
}

fn valid_redirect(uri: &str) -> bool {
    (uri.starts_with("https://") || is_loopback(uri)) && !uri.contains('#')
}

/// Retire le port d'une URL de boucle locale (RFC 8252 §7.3 : le port varie à chaque session).
fn strip_port(uri: &str) -> String {
    let Some(rest) = uri.strip_prefix("http://") else { return uri.to_string() };
    let (host, path) = rest.split_once('/').map(|(h, p)| (h, format!("/{p}"))).unwrap_or((rest, String::new()));
    let host = if host.starts_with('[') {
        host.split_once("]:").map(|(h, _)| format!("{h}]")).unwrap_or(host.to_string())
    } else {
        host.split(':').next().unwrap_or(host).to_string()
    };
    format!("http://{host}{path}")
}

fn redirect_allowed(registered: &[String], uri: &str) -> bool {
    registered.iter().any(|r| r == uri || (is_loopback(r) && is_loopback(uri) && strip_port(r) == strip_port(uri)))
}

fn oauth_error(status: StatusCode, error: &str, description: &str) -> Response {
    (status, Json(json!({ "error": error, "error_description": description }))).into_response()
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

// ------------------------------------------------------------------ découverte

async fn protected_resource(State(s): State<AppState>) -> Json<Value> {
    Json(json!({
        "resource": s.auth.mcp_url(),
        "authorization_servers": [s.auth.public_url],
        "scopes_supported": [SCOPE],
        "bearer_methods_supported": ["header"],
        "resource_name": "School Agent",
    }))
}

async fn authorization_server(State(s): State<AppState>) -> Json<Value> {
    let base = &s.auth.public_url;
    Json(json!({
        "issuer": base,
        "authorization_endpoint": format!("{base}/oauth/authorize"),
        "token_endpoint": format!("{base}/oauth/token"),
        "registration_endpoint": format!("{base}/oauth/register"),
        "scopes_supported": [SCOPE, "offline_access"],
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "token_endpoint_auth_methods_supported": ["none"],
        "code_challenge_methods_supported": ["S256"],
        "authorization_response_iss_parameter_supported": true,
    }))
}

// ------------------------------------------------------------------ enregistrement (RFC 7591)

#[derive(Deserialize)]
struct RegisterBody {
    #[serde(default)]
    redirect_uris: Vec<String>,
    client_name: Option<String>,
}

async fn register(State(s): State<AppState>, body: Option<Json<RegisterBody>>) -> Response {
    let Some(Json(body)) = body else {
        return oauth_error(StatusCode::BAD_REQUEST, "invalid_client_metadata", "corps JSON attendu");
    };
    if body.redirect_uris.is_empty() || body.redirect_uris.len() > 10 || !body.redirect_uris.iter().all(|u| valid_redirect(u)) {
        return oauth_error(StatusCode::BAD_REQUEST, "invalid_redirect_uri", "URI de redirection HTTPS (ou boucle locale) requises");
    }
    let id = format!("pl_{}", random_token());
    let name = body.client_name.map(|n| n.chars().take(80).collect::<String>());
    let res = sqlx::query("INSERT INTO oauth_clients (id, name, redirect_uris) VALUES ($1, $2, $3)")
        .bind(&id)
        .bind(&name)
        .bind(sqlx::types::Json(&body.redirect_uris))
        .execute(&s.db)
        .await;
    if let Err(e) = res {
        tracing::error!(error = %e, "enregistrement client OAuth");
        return oauth_error(StatusCode::INTERNAL_SERVER_ERROR, "server_error", "erreur interne");
    }
    tracing::info!(client = %id, name = ?name, "client OAuth enregistré");
    (
        StatusCode::CREATED,
        Json(json!({
            "client_id": id,
            "client_id_issued_at": chrono::Utc::now().timestamp(),
            "client_name": name,
            "redirect_uris": body.redirect_uris,
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
        })),
    )
        .into_response()
}

async fn client(db: &PgPool, id: &str) -> sqlx::Result<Option<(Option<String>, Vec<String>)>> {
    let row = sqlx::query("SELECT name, redirect_uris FROM oauth_clients WHERE id = $1").bind(id).fetch_optional(db).await?;
    Ok(row.map(|r| {
        let uris: sqlx::types::Json<Vec<String>> = r.get("redirect_uris");
        (r.get("name"), uris.0)
    }))
}

// ------------------------------------------------------------------ autorisation

#[derive(Deserialize, serde::Serialize, Clone, Default)]
struct AuthorizeParams {
    #[serde(default)]
    response_type: String,
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    redirect_uri: String,
    #[serde(default)]
    code_challenge: String,
    #[serde(default)]
    code_challenge_method: String,
    state: Option<String>,
    scope: Option<String>,
    resource: Option<String>,
}

impl AuthorizeParams {
    fn hidden_fields(&self) -> String {
        let mut out = String::new();
        let mut field = |k: &str, v: &str| out.push_str(&format!(r#"<input type="hidden" name="{k}" value="{}">"#, esc(v)));
        field("response_type", &self.response_type);
        field("client_id", &self.client_id);
        field("redirect_uri", &self.redirect_uri);
        field("code_challenge", &self.code_challenge);
        field("code_challenge_method", &self.code_challenge_method);
        if let Some(v) = &self.state {
            field("state", v);
        }
        if let Some(v) = &self.scope {
            field("scope", v);
        }
        if let Some(v) = &self.resource {
            field("resource", v);
        }
        out
    }
}

/// Vérifie la demande. Erreur avant redirection possible : page d'erreur ; sinon redirection d'erreur.
async fn check_request(s: &AppState, p: &AuthorizeParams) -> Result<String, Response> {
    let Ok(Some((name, uris))) = client(&s.db, &p.client_id).await else {
        return Err(error_page("Application inconnue : elle doit d'abord s'enregistrer auprès de School Agent."));
    };
    if !redirect_allowed(&uris, &p.redirect_uri) {
        return Err(error_page("Adresse de retour non autorisée pour cette application."));
    }
    let fail = |e: &str, d: &str| Err(redirect_error(s, p, e, d));
    if p.response_type != "code" {
        return fail("unsupported_response_type", "seul response_type=code est accepté");
    }
    if p.code_challenge.len() < 43 || p.code_challenge_method != "S256" {
        return fail("invalid_request", "PKCE S256 obligatoire");
    }
    if let Some(r) = &p.resource {
        if r.trim_end_matches('/') != s.auth.mcp_url() {
            return fail("invalid_target", "ressource inconnue");
        }
    }
    Ok(name.unwrap_or_else(|| "Une application".into()))
}

fn redirect_error(s: &AppState, p: &AuthorizeParams, error: &str, description: &str) -> Response {
    let mut url = format!(
        "{}{}error={}&error_description={}&iss={}",
        p.redirect_uri,
        if p.redirect_uri.contains('?') { '&' } else { '?' },
        error,
        urlencode(description),
        urlencode(&s.auth.public_url)
    );
    if let Some(st) = &p.state {
        url.push_str(&format!("&state={}", urlencode(st)));
    }
    Redirect::to(&url).into_response()
}

pub fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn error_page(msg: &str) -> Response {
    (StatusCode::BAD_REQUEST, Html(page("Connexion impossible", &format!(r#"<p class="err">{}</p>"#, esc(msg))))).into_response()
}

fn page(title: &str, body: &str) -> String {
    format!(
        r#"<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} · School Agent</title><style>
body{{font:15px/1.5 system-ui,sans-serif;background:#F4F2EC;color:#16171B;display:grid;place-items:center;min-height:100vh;margin:0}}
main{{background:#fff;border:1px solid #E2DED3;border-radius:16px;padding:28px 30px;width:min(420px,92vw)}}
.logo{{width:36px;height:36px;border-radius:10px;background:#16171B;color:#fff;display:grid;place-items:center;font-weight:800}}
h1{{font-size:19px;margin:14px 0 6px}} p{{margin:6px 0}} .muted{{color:#6B6A65;font-size:13px}}
label{{display:block;margin:12px 0 4px;font-weight:600;font-size:13px}}
input[type=email],input[type=password],input[type=text]{{width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #CFCBBF;border-radius:9px;font:inherit}}
.modes{{display:flex;gap:16px;margin-top:14px;font-size:14px}} .modes label{{display:inline;font-weight:400;margin:0}}
button{{margin-top:18px;width:100%;padding:10px;border:0;border-radius:10px;background:#16171B;color:#fff;font:inherit;font-weight:600;cursor:pointer}}
a.alt{{display:block;text-align:center;margin-top:10px;padding:9px;border:1px solid #CFCBBF;border-radius:10px;color:#16171B;text-decoration:none;font-weight:600}}
ul{{padding-left:18px;margin:8px 0}} .err{{color:#B4372E;font-weight:600}} code{{background:#F1EFE8;padding:1px 5px;border-radius:5px}}
</style></head><body><main><div class="logo">P</div>{body}</main></body></html>"#
    )
}

fn consent_form(s: &AppState, p: &AuthorizeParams, client: &str, error: Option<&str>, email: &str, session: Option<&str>) -> Html<String> {
    let host = p.redirect_uri.split('/').nth(2).unwrap_or("?");
    let invite = if s.auth.invite_code.is_some() {
        r#"<label for="invite">Code d'invitation (création de compte uniquement)</label><input id="invite" name="invite" type="text" autocomplete="off">"#
    } else {
        ""
    };
    let err = error.map(|e| format!(r#"<p class="err">{}</p>"#, esc(e))).unwrap_or_default();
    let warn = if is_loopback(&p.redirect_uri) {
        r#"<p class="muted">Attention : le retour se fait vers une application locale de cet ordinateur.</p>"#
    } else {
        ""
    };
    // Retour vers cette page après une connexion Google / GitHub.
    let back = urlencode(&format!("/oauth/authorize?{}", serde_urlencoded::to_string(p).unwrap_or_default()));
    let mut providers = String::new();
    if s.auth.google.is_some() {
        providers.push_str(&format!(r#"<a class="alt" href="/auth/google?next={back}">Continuer avec Google</a>"#));
    }
    if s.auth.github.is_some() {
        providers.push_str(&format!(r#"<a class="alt" href="/auth/github?next={back}">Continuer avec GitHub</a>"#));
    }
    let login = match session {
        Some(who) => format!(
            r#"<form method="post" action="/oauth/authorize">{hidden}<input type="hidden" name="mode" value="session">
<p>Connecté à School Agent en tant que <strong>{who}</strong>.</p>
<button type="submit">Autoriser</button></form>"#,
            hidden = p.hidden_fields(),
            who = esc(who),
        ),
        None => format!(
            r#"{providers}<form method="post" action="/oauth/authorize">{hidden}
<div class="modes"><label><input type="radio" name="mode" value="login" checked> J'ai un compte</label>
<label><input type="radio" name="mode" value="signup"> Créer un compte</label></div>
<label for="email">Email</label><input id="email" name="email" type="email" required autocomplete="email" value="{email}">
<label for="password">Mot de passe</label><input id="password" name="password" type="password" required minlength="8" autocomplete="current-password">
{invite}
<button type="submit">Se connecter et autoriser</button></form>"#,
            hidden = p.hidden_fields(),
            email = esc(email),
        ),
    };
    Html(page(
        "Autoriser l'accès",
        &format!(
            r#"<h1>{client} veut accéder à School Agent</h1>
<p class="muted">Retour vers <code>{host}</code></p>{warn}
<p>Avec votre accord, cette application pourra :</p>
<ul><li>lire vos projets, leurs cartes, leur état, leurs erreurs et leurs coûts ;</li>
<li>proposer des exécutions, que vous validez ensuite dans School Agent ;</li>
<li>arrêter des exécutions en cours.</li></ul>
<p>L’édition des school-agentx et la gestion des équipes, projets et sources sont désactivées par défaut. Vous pouvez les autoriser ou retirer cet accès dans Connecteurs.</p>
<p class="muted">Aucune clé API n'est demandée : le modèle tourne avec votre abonnement {client}.</p>
{err}
{login}"#,
            client = esc(client),
            host = esc(host),
        ),
    ))
}

async fn authorize_page(State(s): State<AppState>, headers: HeaderMap, Query(p): Query<AuthorizeParams>) -> Response {
    let session = crate::accounts::session_account(&s.db, &headers).await;
    match check_request(&s, &p).await {
        Ok(client) => consent_form(&s, &p, &client, None, "", session.as_ref().map(|a| a.email.as_str())).into_response(),
        Err(r) => r,
    }
}

#[derive(Deserialize)]
struct AuthorizeForm {
    #[serde(flatten)]
    params: AuthorizeParams,
    #[serde(default)]
    mode: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    password: String,
    invite: Option<String>,
}

async fn authorize_submit(State(s): State<AppState>, headers: HeaderMap, Form(f): Form<AuthorizeForm>) -> Response {
    let p = f.params;
    let client = match check_request(&s, &p).await {
        Ok(c) => c,
        Err(r) => return r,
    };
    // Session du navigateur : cookie SameSite=Lax, donc jamais envoyé par un formulaire d'un autre site.
    let session = crate::accounts::session_account(&s.db, &headers).await;
    let email = f.email.trim().to_lowercase();
    let again = |msg: &str| consent_form(&s, &p, &client, Some(msg), &email, None).into_response();
    let user = match f.mode.as_str() {
        "session" => match session {
            Some(a) => a.id,
            None => return again("Session expirée : reconnectez-vous."),
        },
        _ if !email.contains('@') || email.len() > 200 => return again("Adresse email invalide."),
        _ if f.password.len() < 8 || f.password.len() > 200 => return again("Le mot de passe doit faire au moins 8 caractères."),
        "signup" => {
            if let Some(code) = &s.auth.invite_code {
                if f.invite.as_deref().map(str::trim) != Some(code.as_str()) {
                    return again("Code d'invitation incorrect.");
                }
            }
            let Ok(hash) = hash_password(&f.password) else { return again("Erreur interne, réessayez.") };
            let id = Uuid::new_v4();
            match sqlx::query("INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING")
                .bind(id)
                .bind(&email)
                .bind(&hash)
                .execute(&s.db)
                .await
            {
                Ok(r) if r.rows_affected() == 1 => id,
                Ok(_) => return again("Un compte existe déjà avec cet email : choisissez « J'ai un compte »."),
                Err(_) => return again("Erreur interne, réessayez."),
            }
        }
        _ => {
            let row = sqlx::query("SELECT id, password_hash FROM users WHERE email = $1").bind(&email).fetch_optional(&s.db).await;
            match row {
                Ok(Some(r)) if r.get::<Option<String>, _>("password_hash").is_some_and(|h| verify_password(&f.password, &h)) => r.get("id"),
                Ok(_) => return again("Email ou mot de passe incorrect."),
                Err(_) => return again("Erreur interne, réessayez."),
            }
        }
    };

    let code = random_token();
    let scope = p.scope.clone().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| SCOPE.into());
    let res = sqlx::query(
        "INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, resource, scope, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '10 minutes')",
    )
    .bind(sha256_hex(&code))
    .bind(&p.client_id)
    .bind(user)
    .bind(&p.redirect_uri)
    .bind(&p.code_challenge)
    .bind(&p.resource)
    .bind(&scope)
    .execute(&s.db)
    .await;
    if res.is_err() {
        return again("Erreur interne, réessayez.");
    }
    tracing::info!(client = %p.client_id, "accès MCP autorisé");
    let mut url = format!(
        "{}{}code={}&iss={}",
        p.redirect_uri,
        if p.redirect_uri.contains('?') { '&' } else { '?' },
        code,
        urlencode(&s.auth.public_url)
    );
    if let Some(st) = &p.state {
        url.push_str(&format!("&state={}", urlencode(st)));
    }
    Redirect::to(&url).into_response()
}

// ------------------------------------------------------------------ jetons

#[derive(Deserialize)]
struct TokenForm {
    grant_type: String,
    code: Option<String>,
    redirect_uri: Option<String>,
    client_id: Option<String>,
    code_verifier: Option<String>,
    refresh_token: Option<String>,
    resource: Option<String>,
}

/// `client_id` du formulaire, ou de l'en-tête Basic si le client l'envoie ainsi.
fn client_from_basic(headers: &HeaderMap) -> Option<String> {
    let v = headers.get(header::AUTHORIZATION)?.to_str().ok()?.strip_prefix("Basic ")?;
    let decoded = String::from_utf8(STANDARD.decode(v).ok()?).ok()?;
    Some(decoded.split(':').next()?.to_string())
}

async fn token(State(s): State<AppState>, headers: HeaderMap, Form(f): Form<TokenForm>) -> Response {
    let client_id = f.client_id.clone().or_else(|| client_from_basic(&headers)).unwrap_or_default();
    let result = match f.grant_type.as_str() {
        "authorization_code" => exchange_code(&s, &client_id, &f).await,
        "refresh_token" => refresh(&s, &client_id, &f).await,
        _ => Err(("unsupported_grant_type", "grant_type non pris en charge")),
    };
    match result {
        Ok(v) => ([(header::CACHE_CONTROL, "no-store")], Json(v)).into_response(),
        Err((e, d)) => oauth_error(StatusCode::BAD_REQUEST, e, d),
    }
}

type Grant = Result<Value, (&'static str, &'static str)>;

async fn exchange_code(s: &AppState, client_id: &str, f: &TokenForm) -> Grant {
    let (Some(code), Some(verifier)) = (&f.code, &f.code_verifier) else {
        return Err(("invalid_request", "code et code_verifier requis"));
    };
    // Usage unique : le code est supprimé au moment où on le lit.
    let row = sqlx::query(
        "DELETE FROM oauth_codes WHERE code_hash = $1 RETURNING client_id, user_id, redirect_uri, code_challenge, resource, scope, expires_at > now() AS valid",
    )
    .bind(sha256_hex(code))
    .fetch_optional(&s.db)
    .await
    .map_err(|_| ("server_error", "erreur interne"))?
    .ok_or(("invalid_grant", "code inconnu ou déjà utilisé"))?;
    if !row.get::<bool, _>("valid") {
        return Err(("invalid_grant", "code expiré"));
    }
    if row.get::<String, _>("client_id") != client_id {
        return Err(("invalid_grant", "code émis pour un autre client"));
    }
    if f.redirect_uri.as_deref() != Some(row.get::<String, _>("redirect_uri").as_str()) {
        return Err(("invalid_grant", "redirect_uri différente"));
    }
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    if challenge != row.get::<String, _>("code_challenge") {
        return Err(("invalid_grant", "vérification PKCE échouée"));
    }
    let resource: Option<String> = row.get("resource");
    if let (Some(asked), Some(granted)) = (&f.resource, &resource) {
        if asked.trim_end_matches('/') != granted.trim_end_matches('/') {
            return Err(("invalid_target", "ressource différente de l'autorisation"));
        }
    }
    // Un assistant qui se reconnecte garde ses droits : même client, même compte. Révoqué, il repart de zéro.
    let grant:Uuid=sqlx::query_scalar(
        "WITH known AS (SELECT id FROM mcp_grants WHERE user_id=$1 AND client_id=$2 ORDER BY created_at DESC LIMIT 1),
              fresh AS (INSERT INTO mcp_grants(user_id,client_id) SELECT $1,$2 WHERE NOT EXISTS (SELECT 1 FROM known) RETURNING id)
         SELECT id FROM known UNION ALL SELECT id FROM fresh")
        .bind(row.get::<Uuid,_>("user_id")).bind(client_id).fetch_one(&s.db).await.map_err(|_| ("server_error","erreur interne"))?;
    issue(s, grant, client_id, row.get("user_id"), &row.get::<String, _>("scope"), resource.as_deref()).await
}

async fn refresh(s: &AppState, client_id: &str, f: &TokenForm) -> Grant {
    let Some(rt) = &f.refresh_token else { return Err(("invalid_request", "refresh_token requis")) };
    // Rotation : l'ancien jeton de rafraîchissement est invalidé.
    let row = sqlx::query(
        "DELETE FROM oauth_tokens WHERE token_hash = $1 AND kind = 'refresh' RETURNING grant_id, client_id, user_id, scope, resource, expires_at > now() AS valid",
    )
    .bind(sha256_hex(rt))
    .fetch_optional(&s.db)
    .await
    .map_err(|_| ("server_error", "erreur interne"))?
    .ok_or(("invalid_grant", "jeton de rafraîchissement inconnu"))?;
    if !row.get::<bool, _>("valid") || row.get::<String, _>("client_id") != client_id {
        return Err(("invalid_grant", "jeton de rafraîchissement invalide"));
    }
    let resource: Option<String> = row.get("resource");
    issue(s, row.get("grant_id"), client_id, row.get("user_id"), &row.get::<String, _>("scope"), resource.as_deref()).await
}

async fn issue(s: &AppState, grant: Uuid, client_id: &str, user: Uuid, scope: &str, resource: Option<&str>) -> Grant {
    let access = random_token();
    let refresh = random_token();
    let insert = |hash: String, kind: &'static str, secs: i64| {
        sqlx::query(
            "INSERT INTO oauth_tokens (token_hash, kind, client_id, user_id, scope, resource, expires_at, grant_id)
             VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7), $8)",
        )
        .bind(hash)
        .bind(kind)
        .bind(client_id.to_string())
        .bind(user)
        .bind(scope.to_string())
        .bind(resource.map(str::to_string))
        .bind(secs as f64)
        .bind(grant)
        .execute(&s.db)
    };
    insert(sha256_hex(&access), "access", ACCESS_SECS).await.map_err(|_| ("server_error", "erreur interne"))?;
    insert(sha256_hex(&refresh), "refresh", REFRESH_DAYS * 86_400).await.map_err(|_| ("server_error", "erreur interne"))?;
    let _ = sqlx::query("DELETE FROM oauth_tokens WHERE expires_at < now() - interval '1 day'").execute(&s.db).await;
    Ok(json!({
        "access_token": access,
        "token_type": "Bearer",
        "expires_in": ACCESS_SECS,
        "refresh_token": refresh,
        "scope": scope,
    }))
}

// ------------------------------------------------------------------ protection de /mcp

/// Exige un jeton d'accès valide ; sinon 401 avec le pointeur vers les métadonnées (RFC 9728).
pub async fn require_token(State(s): State<AppState>, mut req: Request, next: Next) -> Response {
    let bearer = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
        .map(str::to_string);
    let unauthorized = |invalid: bool| {
        let mut v = format!(r#"Bearer resource_metadata="{}", scope="{SCOPE}""#, s.auth.resource_metadata_url());
        if invalid {
            v.push_str(r#", error="invalid_token""#);
        }
        (StatusCode::UNAUTHORIZED, [(header::WWW_AUTHENTICATE, v)], Json(json!({ "error": "unauthorized" }))).into_response()
    };
    let Some(token) = bearer else { return unauthorized(false) };
    let row = sqlx::query(
        "SELECT t.user_id, t.resource, t.grant_id, g.can_edit, g.can_manage, g.can_bounds, u.email, coalesce(c.name, 'Assistant') AS client
         FROM oauth_tokens t JOIN mcp_grants g ON g.id=t.grant_id JOIN users u ON u.id = t.user_id JOIN oauth_clients c ON c.id = t.client_id
         WHERE t.token_hash = $1 AND t.kind = 'access' AND t.expires_at > now()",
    )
    .bind(sha256_hex(&token))
    .fetch_optional(&s.db)
    .await;
    let Ok(Some(row)) = row else { return unauthorized(true) };
    // Le jeton doit avoir été émis pour cette ressource (audience).
    if let Some(r) = row.get::<Option<String>, _>("resource") {
        if r.trim_end_matches('/') != s.auth.mcp_url() {
            return unauthorized(true);
        }
    }
    let _ = sqlx::query("UPDATE mcp_grants SET last_used_at=now() WHERE id=$1 AND (last_used_at IS NULL OR last_used_at < now()-interval '1 minute')")
        .bind(row.get::<Uuid,_>("grant_id")).execute(&s.db).await;
    req.extensions_mut().insert(McpUser { can_bounds:row.get("can_bounds"), can_manage:row.get("can_manage"), can_edit: row.get("can_edit"), id: row.get("user_id"), email: row.get("email"), client: row.get("client") });
    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passwords() {
        let h = hash_password("correct horse").unwrap();
        assert!(verify_password("correct horse", &h));
        assert!(!verify_password("wrong horse", &h));
        assert!(!verify_password("x", "pas-un-hash"));
    }

    #[test]
    fn loopback_redirects_ignore_port() {
        let reg = vec!["http://localhost/callback".to_string(), "https://claude.ai/api/mcp/auth_callback".to_string()];
        assert!(redirect_allowed(&reg, "http://localhost:3118/callback"));
        assert!(redirect_allowed(&reg, "https://claude.ai/api/mcp/auth_callback"));
        assert!(!redirect_allowed(&reg, "https://evil.example/api/mcp/auth_callback"));
        assert!(!redirect_allowed(&reg, "http://localhost:3118/autre"));
        assert!(!valid_redirect("http://exemple.fr/cb"));
        assert!(valid_redirect("https://chatgpt.com/connector_platform_oauth_redirect"));
    }
}
