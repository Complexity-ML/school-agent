//! Serveur School Agent : API HTTP (Axum), synchronisation Yjs du canevas, persistance Postgres.

mod accounts;
mod api;
mod inbound;
mod invitations;
mod auth;
mod canvas_edit;
mod connectors;
mod db;
mod engine;
mod environments;
mod mcp;
mod rooms;
mod quality;
mod secrets;
mod services;
mod triggers;
mod snapshot;
mod teams;

use std::net::SocketAddr;
use std::sync::Arc;

use anyhow::Context;
use axum::Router;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;
use tracing_subscriber::EnvFilter;

#[derive(Clone)]
pub struct AppState {
    pub db: sqlx::PgPool,
    pub rooms: Arc<rooms::Rooms>,
    pub engine: Arc<engine::Engine>,
    pub auth: Arc<auth::AuthConfig>,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "school_agent_server=info,tower_http=info".into()))
        .init();

    let database_url = std::env::var("DATABASE_URL")
        .unwrap_or_else(|_| "postgres://school_agent:school_agent@localhost:5432/school_agent".into());
    let addr: SocketAddr = std::env::var("SCHOOL_AGENT_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".into()).parse()?;

    let db = db::connect(&database_url).await.context("connexion à Postgres")?;
    environments::start(db.clone()).await?;
    let rooms = Arc::new(rooms::Rooms::new(db.clone()));
    let engine = Arc::new(engine::Engine::default());
    engine.spawn(db.clone(), rooms.clone());
    accounts::ensure_admin(&db).await.context("compte administrateur")?;
    let auth = Arc::new(auth::AuthConfig::from_env());
    tracing::info!(url = %auth.mcp_url(), "serveur MCP (connecteur Claude / ChatGPT)");
    let state = AppState { db, rooms, engine, auth };
    triggers::start(state.clone());

    // Serveur MCP : jeton OAuth obligatoire, sinon 401 qui pointe vers la découverte.
    let mcp = Router::new()
        .route_service("/mcp", mcp::service(state.clone()))
        .layer(axum::middleware::from_fn_with_state(state.clone(), auth::require_token));

    // API et synchro du canevas : connexion obligatoire, accès limité aux projets visibles.
    let protected = Router::new()
        .merge(api::router())
        .merge(connectors::router())
        .merge(invitations::router())
        .merge(environments::router())
        .merge(services::router())
        .merge(environments::apps::router())
        .merge(triggers::router())
        .merge(accounts::router())
        .layer(axum::middleware::from_fn_with_state(state.clone(), accounts::guard));

    let mut app = Router::new()
        .merge(protected)
        .merge(accounts::oauth_router())
        .merge(environments::apps::public_router())
        .merge(auth::router())
        .merge(mcp)
        .with_state(state)
        .layer(TraceLayer::new_for_http())
        .layer(CorsLayer::permissive());

    // En production (image Docker), le serveur sert aussi le front compilé.
    if let Ok(dir) = std::env::var("SCHOOL_AGENT_WEB_DIR") {
        let index = format!("{dir}/index.html");
        app = app.fallback_service(ServeDir::new(&dir).fallback(ServeFile::new(index)));
    }

    tracing::info!("School Agent écoute sur http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app).with_graceful_shutdown(shutdown()).await?;
    Ok(())
}

async fn shutdown() {
    let _ = tokio::signal::ctrl_c().await;
}
