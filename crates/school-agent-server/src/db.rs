use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Row};
use uuid::Uuid;

pub async fn connect(url: &str) -> anyhow::Result<PgPool> {
    let pool = PgPoolOptions::new().max_connections(10).connect(url).await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    Ok(pool)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: Uuid,
    pub name: String,
    pub created_at: DateTime<Utc>,
    /// Bêta « automatisation bornée » activée sur ce projet.
    pub beta_bounded: bool,
    /// Compte propriétaire (None : projet de démonstration d'avant les comptes).
    pub owner_id: Option<Uuid>,
    pub team_id: Option<Uuid>,
    pub role: Option<String>,
    pub visibility: String,
}

fn project_from_row(r: sqlx::postgres::PgRow) -> Result<Project, sqlx::Error> {
    Ok(Project {
        id: r.try_get("id")?,
        name: r.try_get("name")?,
        created_at: r.try_get("created_at")?,
        beta_bounded: r.try_get("beta_bounded")?,
        owner_id: r.try_get("owner_id")?,
        team_id: r.try_get("team_id")?,
        role: r.try_get("role").ok(),
        visibility: r.try_get("visibility")?,
    })
}

pub async fn insert_run(db: &PgPool, id: Uuid, project: Uuid, workflow_id: &str, trigger: &str, zone: Option<&str>, zones: &[String]) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO runs (id, project_id, workflow_id, trigger_card, zone_id, zone_ids, status) VALUES ($1, $2, $3, $4, $5, $6, 'running')")
        .bind(id)
        .bind(project)
        .bind(workflow_id)
        .bind(trigger)
        .bind(zone)
        .bind(zones)
        .execute(db)
        .await?;
    Ok(())
}

/// Exécutions en cours d'un projet (éventuellement limitées à une zone) : (id, workflow_id).
pub async fn running_runs(db: &PgPool, project: Uuid, zone: Option<&str>) -> Result<Vec<(Uuid, String)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id, workflow_id FROM runs WHERE project_id = $1 AND status = 'running' AND ($2::text IS NULL OR $2 = ANY(zone_ids))",
    )
    .bind(project)
    .bind(zone)
    .fetch_all(db)
    .await
}

/// Un run parti de cette carte déclencheur tourne encore. Au-delà d'une heure, un run resté
/// « running » (serveur coupé en route) ne bloque plus son horaire.
pub async fn trigger_running(db: &PgPool, project: Uuid, card: &str) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM runs WHERE project_id = $1 AND trigger_card = $2 AND status = 'running' AND started_at > now() - interval '1 hour')",
    )
    .bind(project)
    .bind(card)
    .fetch_one(db)
    .await
}

pub async fn run_workflow(db: &PgPool, project: Uuid, run: Uuid) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT workflow_id FROM runs WHERE project_id = $1 AND id = $2").bind(project).bind(run).fetch_optional(db).await
}

pub async fn get_project(db: &PgPool, id: Uuid) -> Result<Option<Project>, sqlx::Error> {
    sqlx::query("SELECT id, name, created_at, beta_bounded, owner_id, visibility, team_id FROM projects WHERE id = $1 AND archived_at IS NULL")
        .bind(id)
        .fetch_optional(db)
        .await?
        .map(project_from_row)
        .transpose()
}

pub async fn projects_for(db: &PgPool, user: Uuid, archived: bool) -> Result<Vec<Project>, sqlx::Error> {
    sqlx::query("SELECT p.*,project_role(p,$1) AS role FROM projects p
        WHERE (archived_at IS NOT NULL)=$2 AND project_role(p,$1) IS NOT NULL
        AND (NOT $2 OR project_role(p,$1) IN ('admin','owner')) ORDER BY created_at")
        .bind(user).bind(archived).fetch_all(db).await?.into_iter().map(project_from_row).collect()
}

pub async fn role(db: &PgPool, project: Uuid, user: Uuid) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT project_role(p,$2) FROM projects p WHERE id=$1 AND archived_at IS NULL AND project_role(p,$2) IS NOT NULL")
        .bind(project).bind(user).fetch_optional(db).await
}

pub async fn load_doc(db: &PgPool, project: Uuid) -> Result<Option<Vec<u8>>, sqlx::Error> {
    let row = sqlx::query("SELECT state FROM canvas_docs WHERE project_id = $1")
        .bind(project)
        .fetch_optional(db)
        .await?;
    row.map(|r| r.try_get("state")).transpose()
}

pub async fn save_doc(db: &PgPool, project: Uuid, state: &[u8]) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO canvas_docs (project_id, state, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (project_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()",
    )
    .bind(project)
    .bind(state)
    .execute(db)
    .await?;
    Ok(())
}
