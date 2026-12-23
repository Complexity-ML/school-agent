use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Extension, Json, Router};
use school_agent_core::{PortType, WireCheck};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::accounts::Account;
use crate::{db, engine, snapshot, AppState};

pub fn router() -> Router<AppState> {
    Router::new()
        .merge(crate::teams::router())
        .route("/api/inbound/{id}/{card}", axum::routing::post(crate::inbound::receive)
            .layer(axum::extract::DefaultBodyLimit::max(64 * 1024)))
        .route("/api/health", get(health))
        .route("/api/catalog", get(catalog))
        .route("/api/wires/check", get(check_wire))
        .route("/api/projects", get(list_projects).post(crate::teams::create_project))
        .route("/api/engine", get(engine_status))
        .route("/api/dashboard", get(dashboard))
        .route("/api/projects/{id}", get(get_project).patch(crate::teams::patch_project).delete(crate::teams::delete_project))
        .route("/api/projects/{id}/runs", axum::routing::post(start_run))
        .route("/api/projects/{id}/runs/{run}/decision", axum::routing::post(decide))
        .route("/api/projects/{id}/stop", axum::routing::post(stop_runs))
        .route("/api/projects/{id}/bounds/{card}/reset", axum::routing::post(reset_bounds))
        .route("/api/projects/{id}/proposals/{proposal}/decision", axum::routing::post(decide_proposal))
        .route("/api/projects/{id}/reviews",get(crate::quality::reviews))
        .route("/api/projects/{id}/reviews/{review}",axum::routing::post(crate::quality::human))
        .route("/api/projects/{id}/canvas", get(canvas))
        .route("/api/projects/{id}/chat", axum::routing::post(chat))
        .route("/api/projects/{id}/bot/activity", get(bot_activity))
        .route("/api/projects/{id}/objectives", axum::routing::post(add_objective))
        .route("/ws/{id}", get(ws))
}

pub struct ApiError(pub StatusCode, pub String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

impl<E: std::fmt::Display> From<E> for ApiError {
    fn from(e: E) -> Self {
        tracing::error!(error = %e, "erreur interne");
        ApiError(StatusCode::INTERNAL_SERVER_ERROR, "erreur interne".into())
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

async fn health(State(s): State<AppState>) -> ApiResult<Json<serde_json::Value>> {
    sqlx::query("SELECT 1").execute(&s.db).await?;
    Ok(Json(json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") })))
}

/// Le catalogue complet, avec les couleurs des types de fils.
async fn catalog() -> Json<serde_json::Value> {
    let port_types: Vec<_> = PortType::ALL
        .iter()
        .map(|t| json!({ "id": t, "label": t.label(), "color": t.color() }))
        .collect();
    let families: Vec<_> = school_agent_core::CardFamily::ALL
        .iter()
    .map(|f| json!({ "id": f, "label": f.label() }))
    .collect();
    Json(json!({ "cards": school_agent_core::catalog(), "portTypes": port_types, "families": families, "objectives": school_agent_core::objectives::objectives(), "wikiEn": school_agent_core::objectives::wiki_translations() }))
}

#[derive(Deserialize)]
struct WireQuery {
    from: PortType,
    to: PortType,
}

async fn check_wire(Query(q): Query<WireQuery>) -> Json<WireCheck> {
    Json(school_agent_core::check_wire(q.from, q.to))
}

async fn list_projects(State(s): State<AppState>, Extension(me): Extension<Account>) -> ApiResult<Json<Vec<db::Project>>> {
    Ok(Json(db::projects_for(&s.db, me.id, false).await?))
}

/// Tableau de bord : état de chaque projet accessible et dernières exécutions.
pub async fn dashboard(State(s): State<AppState>, Extension(me): Extension<Account>) -> ApiResult<Json<serde_json::Value>> {
    let rows = sqlx::query(
        "WITH mine AS (SELECT p.id, p.name FROM projects p WHERE archived_at IS NULL AND project_role(p, $1) IS NOT NULL)
         SELECT m.id,
                d.updated_at AS edited_at,
                (SELECT count(*) FROM runs r WHERE r.project_id = m.id AND r.status = 'running') AS running,
                (SELECT count(*) FROM proposals x WHERE x.project_id = m.id AND x.status = 'pending') AS pending,
                l.status AS last_status, l.message AS last_message, l.started_at AS last_at
         FROM mine m
         LEFT JOIN canvas_docs d ON d.project_id = m.id
         LEFT JOIN LATERAL (SELECT status, message, started_at FROM runs r WHERE r.project_id = m.id ORDER BY started_at DESC LIMIT 1) l ON true",
    )
    .bind(me.id)
    .fetch_all(&s.db)
    .await?;
    use sqlx::Row;
    let projects: Vec<serde_json::Value> = rows
        .iter()
        .map(|r| {
            let last: Option<String> = r.get("last_status");
            json!({
                "id": r.get::<Uuid, _>("id"),
                "editedAt": r.get::<Option<chrono::DateTime<chrono::Utc>>, _>("edited_at"),
                "running": r.get::<i64, _>("running"),
                "pendingProposals": r.get::<i64, _>("pending"),
                "lastRun": last.map(|st| json!({ "status": st, "message": r.get::<Option<String>, _>("last_message"), "at": r.get::<chrono::DateTime<chrono::Utc>, _>("last_at") })),
            })
        })
        .collect();
    let recent = sqlx::query(
        "SELECT r.id, r.project_id, p.name, r.trigger_card, r.status, r.message, r.started_at, r.ended_at
         FROM runs r JOIN projects p ON p.id = r.project_id
         WHERE p.archived_at IS NULL AND project_role(p, $1) IS NOT NULL
         ORDER BY r.started_at DESC LIMIT 8",
    )
    .bind(me.id)
    .fetch_all(&s.db)
    .await?;
    let recent: Vec<serde_json::Value> = recent
        .iter()
        .map(|r| {
            json!({
                "id": r.get::<Uuid, _>("id"), "projectId": r.get::<Uuid, _>("project_id"), "projectName": r.get::<String, _>("name"),
                "trigger": r.get::<String, _>("trigger_card"), "status": r.get::<String, _>("status"), "message": r.get::<Option<String>, _>("message"),
                "startedAt": r.get::<chrono::DateTime<chrono::Utc>, _>("started_at"), "endedAt": r.get::<Option<chrono::DateTime<chrono::Utc>>, _>("ended_at"),
            })
        })
        .collect();
    Ok(Json(json!({ "projects": projects, "recentRuns": recent })))
}

async fn require_project(s: &AppState, id: Uuid) -> ApiResult<db::Project> {
    db::get_project(&s.db, id).await?.ok_or(ApiError(StatusCode::NOT_FOUND, "projet introuvable".into()))
}

async fn get_project(Extension(role): Extension<String>, State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<db::Project>> {
    let mut p = require_project(&s, id).await?;
    p.role = Some(role);
    Ok(Json(p))
}

async fn canvas(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<school_agent_core::Canvas>> {
    require_project(&s, id).await?;
    let room = s.rooms.get(id).await?;
    Ok(Json(room.with_doc(snapshot::canvas)))
}

#[derive(Deserialize)]
struct ChatBody {
    text: String,
    mode: String,
    /// Zone où ranger les cartes ; par défaut, le message lui-même (« coupe 3 bûches »).
    #[serde(default)]
    theme: Option<String>,
}

/// Libellé de zone tiré d'un message : une ligne, 40 caractères au plus, majuscule initiale.
fn theme_of(text: &str) -> String {
    let line: String = text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(40).collect();
    let mut chars = line.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

/// Chat avec l'agent du bot depuis la vue caméra. « act » : il agit et ses outils deviennent des
/// cartes ; « program » : il choisit seulement ses outils, posés en cartes à exécuter ensuite.
async fn chat(State(s): State<AppState>, Path(id): Path<Uuid>, Json(b): Json<ChatBody>) -> ApiResult<Json<serde_json::Value>> {
    let p = require_project(&s, id).await?;
    let text = b.text.trim();
    if text.is_empty() || text.chars().count() > 500 || !matches!(b.mode.as_str(), "act" | "program") {
        return Err(ApiError(StatusCode::BAD_REQUEST, "Message vide ou trop long, ou mode inconnu".into()));
    }
    let data = engine::bot::chat(text, &b.mode).await.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, e.to_string()))?;
    let cards: Vec<_> = data["steps"].as_array().into_iter().flatten()
        .filter_map(|step| engine::bot::card_for_step(step["name"].as_str()?, &step["args"]))
        .collect();
    let added = cards.len();
    let theme = theme_of(b.theme.as_deref().filter(|t| !t.trim().is_empty()).unwrap_or(text));
    if added > 0 {
        let palette = crate::environments::palette::for_project(&s.db, id).await.map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let room = s.rooms.get(id).await?;
        room.with_doc(|doc| crate::canvas_edit::append_chain(doc, p.beta_bounded, &palette, &theme, cards)).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e))?;
    }
    Ok(Json(json!({ "ok": data["ok"] == true, "reply": data["result"], "added": added, "zone": if added > 0 { Some(theme) } else { None }, "tokens": data["tokens"].as_u64().unwrap_or(0) })))
}

#[derive(Deserialize)]
struct ObjectiveBody {
    objective: String,
    /// Zone choisie ; par défaut, celle de son thème.
    zone: Option<String>,
    /// Endroit où créer sa zone, quand il est lâché dans le vide.
    at: Option<Spot>,
}

#[derive(serde::Deserialize)]
struct Spot {
    x: f64,
    y: f64,
}

/// Pose un objectif Minecraft prédéfini (palette « Objectifs ») dans sa zone, à la suite du dernier.
async fn add_objective(State(s): State<AppState>, Path(id): Path<Uuid>, Json(b): Json<ObjectiveBody>) -> ApiResult<Json<serde_json::Value>> {
    let p = require_project(&s, id).await?;
    let palette = crate::environments::palette::for_project(&s.db, id).await.map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let room = s.rooms.get(id).await?;
    let place = match (&b.zone, &b.at) {
        (Some(zone), _) => crate::canvas_edit::Place::Zone(zone),
        (None, Some(at)) => crate::canvas_edit::Place::At(at.x, at.y),
        (None, None) => crate::canvas_edit::Place::Theme,
    };
    let result = room
        .with_doc(|doc| crate::canvas_edit::add_objective(doc, p.beta_bounded, &palette, &b.objective, place))
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, e))?;
    Ok(Json(result))
}

/// Ce que fait le bot, pour le chat de la vue caméra.
async fn bot_activity(State(s): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<Json<serde_json::Value>> {
    require_project(&s, id).await?;
    let events = engine::bot::activity(40).await.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, e.to_string()))?;
    Ok(Json(json!({ "events": events })))
}

async fn ws(headers: axum::http::HeaderMap, State(s): State<AppState>, Path(id): Path<Uuid>, upgrade: WebSocketUpgrade) -> ApiResult<Response> {
    require_project(&s, id).await?;
    let room = s.rooms.get(id).await?;
    let rooms = s.rooms.clone();
    Ok(upgrade.on_upgrade(move |socket| async move { rooms.serve(room, socket, headers).await }))
}

// ---------------------------------------------------------------- exécution

async fn engine_status(State(s): State<AppState>) -> Json<serde_json::Value> {
    Json(json!({ "ready": s.engine.ready().await }))
}

#[derive(Deserialize)]
struct StartRun {
    trigger: String,
    #[serde(default)]
    payload: serde_json::Value,
}

async fn start_run(State(s): State<AppState>, Path(id): Path<Uuid>, Json(body): Json<StartRun>) -> ApiResult<Json<serde_json::Value>> {
    let (run_id, workflow_id) = launch_run(&s, id, &body.trigger, body.payload).await?;
    Ok(Json(json!({ "runId": run_id, "workflowId": workflow_id })))
}

/// Vérifie qu'un flux peut partir de ce déclencheur (plan valide, bêta activée si besoin).
pub async fn check_run(s: &AppState, id: Uuid, trigger: &str, payload: &serde_json::Value) -> ApiResult<(db::Project, school_agent_core::Canvas, school_agent_core::plan::Plan)> {
    let project = require_project(s, id).await?;
    let room = s.rooms.get(id).await?;
    let canvas = room.with_doc(snapshot::canvas);
    let plan = engine::build(&canvas, trigger, payload).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e))?;
    for card in plan.steps.iter().filter(|c|c.kind.starts_with("source_")){
        crate::environments::palette::resolve(&s.db,id,card).await.map_err(|e|ApiError(StatusCode::BAD_REQUEST,e.to_string()))?;
    }
    if let Some(old) = plan.steps.iter().find(|c| school_agent_core::catalog::find(&c.kind).is_none()) {
        return Err(ApiError(StatusCode::BAD_REQUEST, format!("La carte « {} » n'existe plus dans School Agent. Supprimez-la ou remplacez-la par une carte de service.", old.label)));
    }
    if engine::uses_beta(&plan) && !project.beta_bounded {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Ce flux utilise l'automatisation bornée : activez la bêta sur le projet d'abord.".into(),
        ));
    }
    Ok((project, canvas, plan))
}

/// Démarre une exécution réelle (workflow Temporal). Renvoie (run_id, workflow_id).
pub async fn launch_run(s: &AppState, id: Uuid, trigger: &str, payload: serde_json::Value) -> ApiResult<(String, String)> {
    launch(s,id,trigger,payload,false).await
}

pub(crate) async fn launch(s: &AppState, id: Uuid, trigger: &str, payload: serde_json::Value, external: bool) -> ApiResult<(String,String)> {
    if !s.engine.ready().await {
        return Err(ApiError(StatusCode::SERVICE_UNAVAILABLE, "Le moteur d'exécution (Temporal) n'est pas connecté.".into()));
    }
    let (_, canvas, plan) = check_run(s, id, trigger, &payload).await?;
    if external && !plan.card(trigger).is_some_and(|c| {
        c.kind == "webhook" || (c.kind == "source_event" && c.config.get("receive").and_then(|v| v.as_bool()) == Some(true))
    }) {
        return Err(ApiError(StatusCode::FORBIDDEN, "Réception inactive pour cette carte".into()));
    }
    let zone = canvas.cards.iter().find(|c| c.id == trigger).and_then(|c| c.zone_id.clone());
    let zones: Vec<_> = plan.steps.iter().filter_map(|c| c.zone_id.clone()).collect::<std::collections::BTreeSet<_>>().into_iter().collect();
    let run_id = engine::new_run_id();
    let run_uuid: Uuid = run_id.parse()?;
    let workflow_id = format!("school-agent-{run_id}");
    db::insert_run(&s.db, run_uuid, id, &workflow_id, trigger, zone.as_deref(), &zones).await?;
    engine::live::write(&s.rooms, id, vec![("runs", run_id.clone(), engine::run_entry(trigger, zone.as_deref(), &zones, &workflow_id, &payload))]).await?;
    let roles = engine::roles(&plan);
    let input = engine::workflow::RunInput { project: id, run_id: run_id.clone(), plan, payload, roles, alert: snapshot::ping(&canvas).alert };
    if let Err(e) = s.engine.start(input).await {
        tracing::error!(error = %e, "démarrage du workflow");
        return Err(ApiError(StatusCode::SERVICE_UNAVAILABLE, format!("Impossible de démarrer l'exécution : {e}")));
    }
    Ok((run_id, workflow_id))
}

#[derive(Deserialize)]
struct ProposalDecision {
    approved: bool,
}

/// Un humain valide (ou refuse) une exécution proposée par un assistant via MCP.
async fn decide_proposal(
    State(s): State<AppState>,
    Path((id, proposal)): Path<(Uuid, Uuid)>,
    Json(body): Json<ProposalDecision>,
) -> ApiResult<Json<serde_json::Value>> {
    let row: Option<(String, serde_json::Value, String)> =
        sqlx::query_as("SELECT trigger, payload, status FROM proposals WHERE id = $1 AND project_id = $2")
            .bind(proposal)
            .bind(id)
            .fetch_optional(&s.db)
            .await?;
    let (trigger, payload, status) = row.ok_or(ApiError(StatusCode::NOT_FOUND, "proposition introuvable".into()))?;
    if status != "pending" {
        return Err(ApiError(StatusCode::CONFLICT, "cette proposition a déjà été traitée".into()));
    }
    let (status, run_id) = if body.approved {
        let (run_id, _) = launch_run(&s, id, &trigger, payload).await?;
        ("approved", Some(run_id))
    } else {
        ("refused", None)
    };
    let run_uuid: Option<Uuid> = run_id.as_deref().and_then(|r| r.parse().ok());
    sqlx::query("UPDATE proposals SET status = $2, run_id = $3, decided_at = now() WHERE id = $1")
        .bind(proposal)
        .bind(status)
        .bind(run_uuid)
        .execute(&s.db)
        .await?;
    crate::mcp::publish_proposal(&s, id, proposal).await?;
    Ok(Json(json!({ "status": status, "runId": run_id })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DecisionBody {
    card_id: String,
    approved: bool,
}

async fn decide(
    State(s): State<AppState>,
    Path((id, run)): Path<(Uuid, Uuid)>,
    Json(body): Json<DecisionBody>,
) -> ApiResult<StatusCode> {
    let wf = db::run_workflow(&s.db, id, run).await?.ok_or(ApiError(StatusCode::NOT_FOUND, "exécution introuvable".into()))?;
    s.engine.decide(&wf, &body.card_id, body.approved).await.map_err(|e| ApiError(StatusCode::SERVICE_UNAVAILABLE, e.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StopBody {
    zone_id: Option<String>,
}

/// Bouton d'arrêt : coupe toutes les séquences en cours du projet ou d'une zone.
async fn stop_runs(State(s): State<AppState>, Path(id): Path<Uuid>, body: Option<Json<StopBody>>) -> ApiResult<Json<serde_json::Value>> {
    require_project(&s, id).await?;
    let zone = body.and_then(|b| b.0.zone_id);
    let runs = db::running_runs(&s.db, id, zone.as_deref()).await?;
    let mut stopped = 0;
    for (_, wf) in &runs {
        match s.engine.stop(wf, "avec le bouton d'arrêt").await {
            Ok(()) => stopped += 1,
            Err(e) => tracing::warn!(error = %e, workflow = %wf, "arrêt"),
        }
    }
    Ok(Json(json!({ "stopped": stopped })))
}

async fn reset_bounds(State(s): State<AppState>, Path((id, card)): Path<(Uuid, String)>) -> ApiResult<StatusCode> {
    require_project(&s, id).await?;
    sqlx::query("DELETE FROM bounds_state WHERE project_id = $1 AND card_id = $2").bind(id).bind(&card).execute(&s.db).await?;
    engine::live::write(&s.rooms, id, vec![("live", format!("bounds:{card}"), serde_json::Value::Null)]).await?;
    Ok(StatusCode::NO_CONTENT)
}
