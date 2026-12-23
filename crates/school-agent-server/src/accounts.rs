//! Comptes de l'interface web : connexion obligatoire (email + mot de passe, Google, GitHub),
//! sessions par cookie, administrateur par défaut et accès aux projets.
//!
//! - Les droits des projets sont calculés par project_role.
//! - L'administrateur est créé au démarrage à partir de `SCHOOL_AGENT_ADMIN_EMAIL`, avec un mot de passe
//!   aléatoire affiché une seule fois dans les journaux (à changer depuis l'interface).
//! - Google et GitHub s'activent quand leurs identifiants OAuth sont fournis.

use axum::extract::{Path, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, patch, post};
use axum::{Extension, Json, Router};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::api::{ApiError, ApiResult};
use crate::auth::{hash_password, random_token, sha256_hex, verify_password};
use crate::{db, AppState};

pub const SESSION_COOKIE: &str = "school_agent_session";
const STATE_COOKIE: &str = "school_agent_oauth";
const SESSION_DAYS: i64 = 30;

/// Compte connecté, posé dans les extensions de la requête par [`guard`].
#[derive(Debug, Clone)]
pub struct Account {
    pub id: Uuid,
    pub email: String,
    pub is_admin: bool,
}

/// Identifiants OAuth d'un fournisseur de connexion (Google ou GitHub).
#[derive(Debug, Clone)]
pub struct OAuthApp {
    pub client_id: String,
    pub client_secret: String,
}

impl OAuthApp {
    pub fn from_env(prefix: &str) -> Option<Self> {
        let id = std::env::var(format!("{prefix}_CLIENT_ID")).ok().filter(|v| !v.trim().is_empty())?;
        let secret = std::env::var(format!("{prefix}_CLIENT_SECRET")).ok().filter(|v| !v.trim().is_empty())?;
        Some(OAuthApp { client_id: id.trim().into(), client_secret: secret.trim().into() })
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/auth/me", get(me))
        .route("/api/auth/signup", post(signup))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/password", post(change_password))
        .route("/api/admin/users", get(admin_users))
        .route("/api/admin/users/{id}", patch(admin_patch_user).delete(admin_delete_user))
}

/// Routes de redirection Google / GitHub (hors /api : navigation pleine page).
pub fn oauth_router() -> Router<AppState> {
    Router::new()
        .route("/auth/{provider}", get(oauth_start))
        .route("/auth/{provider}/callback", get(oauth_callback))
}

// ------------------------------------------------------------------ cookies et sessions

pub fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v.to_string())
}

fn secure(s: &AppState) -> &'static str {
    if s.auth.public_url.starts_with("https://") {
        "; Secure"
    } else {
        ""
    }
}

fn session_cookie(s: &AppState, token: &str, max_age: i64) -> HeaderValue {
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{}",
        secure(s)
    ))
    .expect("cookie ASCII")
}

/// Ouvre une session et renvoie l'en-tête Set-Cookie correspondant.
async fn open_session(s: &AppState, user: Uuid) -> Result<HeaderValue, sqlx::Error> {
    let token = random_token();
    sqlx::query("INSERT INTO web_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))")
        .bind(sha256_hex(&token))
        .bind(user)
        .bind(SESSION_DAYS as i32)
        .execute(&s.db)
        .await?;
    Ok(session_cookie(s, &token, SESSION_DAYS * 86_400))
}

/// Compte de la session du navigateur, s'il y en a une valide.
pub async fn session_account(db: &PgPool, headers: &HeaderMap) -> Option<Account> {
    let token = cookie(headers, SESSION_COOKIE)?;
    let row = sqlx::query(
        "SELECT u.id, u.email, u.is_admin FROM web_sessions w JOIN users u ON u.id = w.user_id
         WHERE w.token_hash = $1 AND w.expires_at > now()",
    )
    .bind(sha256_hex(&token))
    .fetch_optional(db)
    .await
    .ok()??;
    Some(Account { id: row.get("id"), email: row.get("email"), is_admin: row.get("is_admin") })
}

fn project_in_path(path: &str) -> Option<Uuid> {
    let rest = path.strip_prefix("/api/projects/").or_else(|| path.strip_prefix("/ws/"))?;
    rest.split('/').next()?.parse().ok()
}

fn is_public(path: &str) -> bool {
    matches!(path, "/api/health" | "/api/catalog" | "/api/wires/check")
        || path.starts_with("/api/auth/")
        || path.starts_with("/api/inbound/")  // jeton propre à la carte
        || path.starts_with("/api/hooks/") // adresse secrète d'un appel entrant
        || path.starts_with("/api/sources/") // jeton propre à la source
}

/// Connexion obligatoire sur l'API et la synchro du canevas, et accès limité aux projets visibles.
pub async fn guard(State(s): State<AppState>, mut req: Request, next: Next) -> Response {
    let path = req.uri().path().to_string();
    if is_public(&path) {
        return next.run(req).await;
    }
    let Some(account) = session_account(&s.db, req.headers()).await else {
        return ApiError(StatusCode::UNAUTHORIZED, "connexion requise".into()).into_response();
    };
    if path.starts_with("/api/admin/") && !account.is_admin {
        return ApiError(StatusCode::FORBIDDEN, "réservé aux administrateurs".into()).into_response();
    }
    if path.starts_with("/api/projects/") || path.starts_with("/ws/") {
        let Some(project) = project_in_path(&path) else {
            return ApiError(StatusCode::NOT_FOUND, "projet introuvable".into()).into_response();
        };
        match db::role(&s.db, project, account.id).await {
            Ok(Some(role)) => {
                if role == "reader" && req.method() != "GET" && path != format!("/api/projects/{project}/copy") {
                    return ApiError(StatusCode::FORBIDDEN, "Lecture seule".into()).into_response();
                }
                req.extensions_mut().insert(role);
            }
            // Même réponse qu'un projet inexistant : on ne révèle pas les projets des autres.
            Ok(None) => return ApiError(StatusCode::NOT_FOUND, "projet introuvable".into()).into_response(),
            Err(e) => return ApiError::from(e).into_response(),
        }
    }
    req.extensions_mut().insert(account);
    next.run(req).await
}

// ------------------------------------------------------------------ email + mot de passe

fn account_json(a: &Account) -> Value {
    json!({ "id": a.id, "email": a.email, "isAdmin": a.is_admin })
}

async fn me(State(s): State<AppState>, headers: HeaderMap) -> Json<Value> {
    let user = session_account(&s.db, &headers).await;
    Json(json!({
        "user": user.as_ref().map(account_json),
        "providers": { "google": s.auth.google.is_some(), "github": s.auth.github.is_some() },
        "inviteRequired": s.auth.invite_code.is_some(),
    }))
}

#[derive(Deserialize)]
struct Credentials {
    email: String,
    password: String,
    invite: Option<String>,
}

fn bad(msg: &str) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, msg.into())
}

pub fn normalize_email(email: &str) -> Option<String> {
    let e = email.trim().to_lowercase();
    let (local, domain) = e.split_once('@')?;
    (!local.is_empty() && domain.contains('.') && e.len() <= 200 && !e.contains(char::is_whitespace)).then_some(e)
}

fn check_password(p: &str) -> ApiResult<()> {
    if p.len() < 8 || p.len() > 200 {
        return Err(bad("Le mot de passe doit faire au moins 8 caractères."));
    }
    Ok(())
}

fn with_cookie(cookie: HeaderValue, body: Value) -> Response {
    ([(header::SET_COOKIE, cookie)], Json(body)).into_response()
}

async fn signup(State(s): State<AppState>, Json(c): Json<Credentials>) -> ApiResult<Response> {
    let email = normalize_email(&c.email).ok_or_else(|| bad("Adresse email invalide."))?;
    check_password(&c.password)?;
    if let Some(code) = &s.auth.invite_code {
        if c.invite.as_deref().map(str::trim) != Some(code.as_str()) {
            return Err(ApiError(StatusCode::FORBIDDEN, "Code d'invitation incorrect.".into()));
        }
    }
    let hash = hash_password(&c.password)?;
    let id = Uuid::new_v4();
    let inserted = sqlx::query("INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING")
        .bind(id)
        .bind(&email)
        .bind(&hash)
        .execute(&s.db)
        .await?;
    if inserted.rows_affected() == 0 {
        return Err(ApiError(StatusCode::CONFLICT, "Un compte existe déjà avec cet email : connectez-vous.".into()));
    }
    tracing::info!(user = %id, "compte créé (email)");
    let a = Account { id, email, is_admin: false };
    Ok(with_cookie(open_session(&s, id).await?, json!({ "user": account_json(&a) })))
}

async fn login(State(s): State<AppState>, Json(c): Json<Credentials>) -> ApiResult<Response> {
    let email = normalize_email(&c.email).unwrap_or_default();
    let row = sqlx::query("SELECT id, email, is_admin, password_hash FROM users WHERE email = $1")
        .bind(&email)
        .fetch_optional(&s.db)
        .await?;
    let wrong = || ApiError(StatusCode::UNAUTHORIZED, "Email ou mot de passe incorrect.".into());
    let row = row.ok_or_else(wrong)?;
    let Some(hash) = row.get::<Option<String>, _>("password_hash") else {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "Ce compte se connecte avec Google ou GitHub.".into(),
        ));
    };
    if !verify_password(&c.password, &hash) {
        return Err(wrong());
    }
    let a = Account { id: row.get("id"), email: row.get("email"), is_admin: row.get("is_admin") };
    Ok(with_cookie(open_session(&s, a.id).await?, json!({ "user": account_json(&a) })))
}

async fn logout(State(s): State<AppState>, headers: HeaderMap) -> ApiResult<Response> {
    if let Some(token) = cookie(&headers, SESSION_COOKIE) {
        sqlx::query("DELETE FROM web_sessions WHERE token_hash = $1").bind(sha256_hex(&token)).execute(&s.db).await?;
    }
    Ok(([(header::SET_COOKIE, session_cookie(&s, "", 0))], StatusCode::NO_CONTENT).into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PasswordChange {
    #[serde(default)]
    current: String,
    new_password: String,
}

/// Change (ou crée, pour un compte Google / GitHub) le mot de passe du compte connecté.
async fn change_password(State(s): State<AppState>, headers: HeaderMap, Json(b): Json<PasswordChange>) -> ApiResult<StatusCode> {
    let a = session_account(&s.db, &headers).await.ok_or(ApiError(StatusCode::UNAUTHORIZED, "connexion requise".into()))?;
    check_password(&b.new_password)?;
    let current: Option<String> = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1").bind(a.id).fetch_one(&s.db).await?;
    if let Some(hash) = current {
        if !verify_password(&b.current, &hash) {
            return Err(ApiError(StatusCode::FORBIDDEN, "Mot de passe actuel incorrect.".into()));
        }
    }
    sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1").bind(a.id).bind(hash_password(&b.new_password)?).execute(&s.db).await?;
    // Les autres sessions du compte sont fermées.
    let token = cookie(&headers, SESSION_COOKIE).unwrap_or_default();
    sqlx::query("DELETE FROM web_sessions WHERE user_id = $1 AND token_hash <> $2").bind(a.id).bind(sha256_hex(&token)).execute(&s.db).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------ administration

async fn admin_users(State(s): State<AppState>) -> ApiResult<Json<Value>> {
    let rows = sqlx::query(
        "SELECT u.id, u.email, u.is_admin, u.created_at, u.password_hash IS NOT NULL AS has_password,
                u.google_sub IS NOT NULL AS google, u.github_id IS NOT NULL AS github,
                (SELECT count(*) FROM projects p WHERE p.owner_id = u.id) AS projects
         FROM users u ORDER BY u.created_at",
    )
    .fetch_all(&s.db)
    .await?;
    Ok(Json(Value::Array(
        rows.iter()
            .map(|r| {
                json!({
                    "id": r.get::<Uuid, _>("id"), "email": r.get::<String, _>("email"),
                    "isAdmin": r.get::<bool, _>("is_admin"),
                    "createdAt": r.get::<chrono::DateTime<chrono::Utc>, _>("created_at"),
                    "password": r.get::<bool, _>("has_password"),
                    "google": r.get::<bool, _>("google"), "github": r.get::<bool, _>("github"),
                    "projects": r.get::<i64, _>("projects"),
                })
            })
            .collect(),
    )))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserPatch {
    is_admin: Option<bool>,
}

async fn admin_patch_user(
    State(s): State<AppState>,
    Extension(me): Extension<Account>,
    Path(id): Path<Uuid>,
    Json(b): Json<UserPatch>,
) -> ApiResult<StatusCode> {
    if let Some(on) = b.is_admin {
        if id == me.id && !on {
            return Err(bad("Vous ne pouvez pas retirer vos propres droits d'administrateur."));
        }
        sqlx::query("UPDATE users SET is_admin = $2 WHERE id = $1").bind(id).bind(on).execute(&s.db).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Supprime un compte. Ses projets restent, sans propriétaire.
async fn admin_delete_user(State(s): State<AppState>, Extension(me): Extension<Account>, Path(id): Path<Uuid>) -> ApiResult<StatusCode> {
    if id == me.id {
        return Err(bad("Vous ne pouvez pas supprimer votre propre compte ici."));
    }
    if sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT FROM teams WHERE owner_id=$1)").bind(id).fetch_one(&s.db).await? {
        return Err(bad("Ce compte possède une équipe."));
    }
    let r = sqlx::query("DELETE FROM users WHERE id = $1").bind(id).execute(&s.db).await?;
    if r.rows_affected() == 0 {
        return Err(ApiError(StatusCode::NOT_FOUND, "compte introuvable".into()));
    }
    tracing::info!(user = %id, by = %me.id, "compte supprimé par un admin");
    Ok(StatusCode::NO_CONTENT)
}

/// Crée l'administrateur au démarrage s'il n'existe pas, ou lui rend ses droits.
pub async fn ensure_admin(db: &PgPool) -> anyhow::Result<()> {
    let Some(email) = std::env::var("SCHOOL_AGENT_ADMIN_EMAIL").ok().and_then(|e| normalize_email(&e)) else {
        return Ok(());
    };
    let promoted = sqlx::query("UPDATE users SET is_admin = true, email_verified = true WHERE email = $1").bind(&email).execute(db).await?;
    if promoted.rows_affected() > 0 {
        return Ok(());
    }
    let password = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 12]>());
    sqlx::query("INSERT INTO users (id, email, password_hash, is_admin, email_verified) VALUES ($1, $2, $3, true, true)")
        .bind(Uuid::new_v4())
        .bind(&email)
        .bind(hash_password(&password)?)
        .execute(db)
        .await?;
    tracing::warn!(
        "Compte administrateur créé : {email} / mot de passe provisoire : {password} (affiché une seule fois, à changer dans School Agent)"
    );
    Ok(())
}

// ------------------------------------------------------------------ Google et GitHub

struct ProviderSpec {
    authorize: &'static str,
    token: &'static str,
    scope: &'static str,
    label: &'static str,
    /// Requêtes SQL fixes sur la colonne d'identifiant du fournisseur (google_sub ou github_id).
    find_sql: &'static str,
    link_sql: &'static str,
    insert_sql: &'static str,
}

fn spec(provider: &str) -> Option<ProviderSpec> {
    match provider {
        "google" => Some(ProviderSpec {
            authorize: "https://accounts.google.com/o/oauth2/v2/auth",
            token: "https://oauth2.googleapis.com/token",
            scope: "openid email",
            label: "Google",
            find_sql: "SELECT id FROM users WHERE google_sub = $1",
            link_sql: "UPDATE users SET google_sub = $2 WHERE id = $1",
            insert_sql: "INSERT INTO users (id, email, email_verified, google_sub) VALUES ($1, $2, true, $3)",
        }),
        "github" => Some(ProviderSpec {
            authorize: "https://github.com/login/oauth/authorize",
            token: "https://github.com/login/oauth/access_token",
            scope: "read:user user:email",
            label: "GitHub",
            find_sql: "SELECT id FROM users WHERE github_id = $1",
            link_sql: "UPDATE users SET github_id = $2 WHERE id = $1",
            insert_sql: "INSERT INTO users (id, email, email_verified, github_id) VALUES ($1, $2, true, $3)",
        }),
        _ => None,
    }
}

fn app<'a>(s: &'a AppState, provider: &str) -> Option<&'a OAuthApp> {
    match provider {
        "google" => s.auth.google.as_ref(),
        "github" => s.auth.github.as_ref(),
        _ => None,
    }
}

fn callback_url(s: &AppState, provider: &str) -> String {
    format!("{}/auth/{provider}/callback", s.auth.public_url)
}

/// Seules les redirections internes au site sont acceptées après connexion.
fn safe_next(next: Option<&str>) -> String {
    match next {
        Some(n) if n.starts_with('/') && !n.starts_with("//") && !n.contains('\\') => n.to_string(),
        _ => "/".into(),
    }
}

fn login_error(msg: &str) -> Response {
    Redirect::to(&format!("/?auth_error={}", crate::auth::urlencode(msg))).into_response()
}

#[derive(Deserialize)]
struct StartQuery {
    next: Option<String>,
}

async fn oauth_start(State(s): State<AppState>, Path(provider): Path<String>, Query(q): Query<StartQuery>) -> Response {
    let (Some(spec), Some(app)) = (spec(&provider), app(&s, &provider)) else {
        return login_error("Ce mode de connexion n'est pas activé sur cette instance.");
    };
    let state = random_token();
    let next = URL_SAFE_NO_PAD.encode(safe_next(q.next.as_deref()));
    let cookie = format!(
        "{STATE_COOKIE}={provider}.{state}.{next}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=600{}",
        secure(&s)
    );
    let redirect = callback_url(&s, &provider);
    let mut params = vec![
        ("client_id", app.client_id.as_str()),
        ("redirect_uri", redirect.as_str()),
        ("response_type", "code"),
        ("scope", spec.scope),
        ("state", state.as_str()),
    ];
    if provider == "google" {
        params.push(("prompt", "select_account"));
    }
    let params = serde_urlencoded::to_string(params).unwrap_or_default();
    let url = format!("{}?{params}", spec.authorize);
    ([(header::SET_COOKIE, HeaderValue::from_str(&cookie).expect("cookie ASCII"))], Redirect::to(&url)).into_response()
}

#[derive(Deserialize)]
struct CallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

/// Identité renvoyée par le fournisseur.
struct Identity {
    subject: String,
    email: Option<String>,
}

async fn oauth_callback(
    State(s): State<AppState>,
    Path(provider): Path<String>,
    Query(q): Query<CallbackQuery>,
    headers: HeaderMap,
) -> Response {
    let (Some(spec), Some(app)) = (spec(&provider), app(&s, &provider)) else {
        return login_error("Ce mode de connexion n'est pas activé sur cette instance.");
    };
    if q.error.is_some() {
        return login_error(&format!("Connexion {} annulée.", spec.label));
    }
    // Le state doit correspondre au cookie posé au départ (protection CSRF).
    let saved = cookie(&headers, STATE_COOKIE).unwrap_or_default();
    let mut parts = saved.splitn(3, '.');
    let (Some(p), Some(st), Some(next)) = (parts.next(), parts.next(), parts.next()) else {
        return login_error("Session de connexion expirée, réessayez.");
    };
    if p != provider || q.state.as_deref() != Some(st) {
        return login_error("Session de connexion expirée, réessayez.");
    }
    let next = URL_SAFE_NO_PAD.decode(next).ok().and_then(|b| String::from_utf8(b).ok());
    let next = safe_next(next.as_deref());
    let Some(code) = q.code else { return login_error("Réponse du fournisseur incomplète.") };

    let identity = match fetch_identity(&s, &provider, &spec, app, &code).await {
        Ok(i) => i,
        Err(e) => {
            tracing::warn!(provider = %provider, error = %e, "connexion OAuth");
            return login_error(&format!("La connexion {} a échoué, réessayez.", spec.label));
        }
    };
    let user = match link_or_create(&s, &spec, identity).await {
        Ok(Ok(u)) => u,
        Ok(Err(msg)) => return login_error(&msg),
        Err(e) => {
            tracing::error!(error = %e, "compte OAuth");
            return login_error("Erreur interne, réessayez.");
        }
    };
    let Ok(session) = open_session(&s, user).await else { return login_error("Erreur interne, réessayez.") };
    let clear = HeaderValue::from_str(&format!("{STATE_COOKIE}=; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=0{}", secure(&s)))
        .expect("cookie ASCII");
    let mut res = Redirect::to(&next).into_response();
    res.headers_mut().append(header::SET_COOKIE, session);
    res.headers_mut().append(header::SET_COOKIE, clear);
    res
}

async fn fetch_identity(s: &AppState, provider: &str, spec: &ProviderSpec, app: &OAuthApp, code: &str) -> anyhow::Result<Identity> {
    let http = reqwest::Client::builder().user_agent("School Agent").timeout(std::time::Duration::from_secs(15)).build()?;
    let form = serde_urlencoded::to_string([
        ("grant_type", "authorization_code"),
        ("code", code),
        ("client_id", &app.client_id),
        ("client_secret", &app.client_secret),
        ("redirect_uri", &callback_url(s, provider)),
    ])?;
    let token: Value = http
        .post(spec.token)
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(header::ACCEPT, "application/json")
        .body(form)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let access = token.get("access_token").and_then(Value::as_str).ok_or_else(|| anyhow::anyhow!("pas de jeton : {token}"))?;

    if provider == "google" {
        let info: Value = http
            .get("https://openidconnect.googleapis.com/v1/userinfo")
            .bearer_auth(access)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let subject = info.get("sub").and_then(Value::as_str).ok_or_else(|| anyhow::anyhow!("sub absent"))?.to_string();
        let verified = info.get("email_verified").and_then(Value::as_bool).unwrap_or(false);
        let email = info.get("email").and_then(Value::as_str).filter(|_| verified).map(str::to_string);
        return Ok(Identity { subject, email });
    }

    let gh = |url: &'static str| {
        http.get(url).bearer_auth(access).header(header::ACCEPT, "application/vnd.github+json").send()
    };
    let user: Value = gh("https://api.github.com/user").await?.error_for_status()?.json().await?;
    let subject = user.get("id").and_then(Value::as_i64).ok_or_else(|| anyhow::anyhow!("id GitHub absent"))?.to_string();
    let emails: Value = gh("https://api.github.com/user/emails").await?.error_for_status()?.json().await?;
    let email = emails
        .as_array()
        .into_iter()
        .flatten()
        .find(|e| e.get("primary").and_then(Value::as_bool) == Some(true) && e.get("verified").and_then(Value::as_bool) == Some(true))
        .and_then(|e| e.get("email").and_then(Value::as_str))
        .map(str::to_string);
    Ok(Identity { subject, email })
}

/// Retrouve le compte lié, le relie par email vérifié, ou le crée. `Ok(Err(msg))` : refus à afficher.
async fn link_or_create(s: &AppState, spec: &ProviderSpec, id: Identity) -> anyhow::Result<Result<Uuid, String>> {
    if let Some(user) = sqlx::query_scalar::<_, Uuid>(spec.find_sql)
        .bind(&id.subject)
        .fetch_optional(&s.db)
        .await?
    {
        return Ok(Ok(user));
    }
    let Some(email) = id.email.as_deref().and_then(normalize_email) else {
        return Ok(Err(format!("Votre compte {} n'a pas d'adresse email vérifiée.", spec.label)));
    };
    if let Some(row) = sqlx::query("SELECT id, email_verified FROM users WHERE email = $1").bind(&email).fetch_optional(&s.db).await? {
        let user: Uuid = row.get("id");
        if !row.get::<bool, _>("email_verified") {
            // L'adresse n'avait jamais été prouvée : le fournisseur la prouve maintenant. On retire le
            // mot de passe et les accès ouverts avant, au cas où quelqu'un d'autre aurait créé ce compte.
            sqlx::query("UPDATE users SET password_hash = NULL, email_verified = true WHERE id = $1").bind(user).execute(&s.db).await?;
            sqlx::query("DELETE FROM web_sessions WHERE user_id = $1").bind(user).execute(&s.db).await?;
            sqlx::query("DELETE FROM oauth_tokens WHERE user_id = $1").bind(user).execute(&s.db).await?;
        }
        sqlx::query(spec.link_sql).bind(user).bind(&id.subject).execute(&s.db).await?;
        return Ok(Ok(user));
    }
    if s.auth.invite_code.is_some() {
        return Ok(Err(
            "La création de compte se fait sur invitation : créez d'abord votre compte avec le code d'invitation.".into(),
        ));
    }
    let user = Uuid::new_v4();
    sqlx::query(spec.insert_sql)
        .bind(user)
        .bind(&email)
        .bind(&id.subject)
        .execute(&s.db)
        .await?;
    tracing::info!(user = %user, provider = spec.label, "compte créé (OAuth)");
    Ok(Ok(user))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_cookies() {
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, HeaderValue::from_static("a=1; school_agent_session=abc; b=2"));
        assert_eq!(cookie(&h, SESSION_COOKIE).as_deref(), Some("abc"));
        assert_eq!(cookie(&h, "zz"), None);
    }

    #[test]
    fn project_paths() {
        let id = Uuid::new_v4();
        assert_eq!(project_in_path(&format!("/api/projects/{id}/runs")), Some(id));
        assert_eq!(project_in_path(&format!("/ws/{id}")), Some(id));
        assert_eq!(project_in_path("/api/projects"), None);
    }

    #[test]
    fn only_local_redirects() {
        assert_eq!(safe_next(Some("/oauth/authorize?x=1")), "/oauth/authorize?x=1");
        assert_eq!(safe_next(Some("//evil.example")), "/");
        assert_eq!(safe_next(Some("https://evil.example")), "/");
        assert_eq!(safe_next(None), "/");
    }

    #[test]
    fn emails() {
        assert_eq!(normalize_email(" Boris@Example.COM ").as_deref(), Some("boris@example.com"));
        assert_eq!(normalize_email("pas-un-email"), None);
    }
}
