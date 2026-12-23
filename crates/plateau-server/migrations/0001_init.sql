CREATE TABLE IF NOT EXISTS projects (
    id          UUID PRIMARY KEY,
    name        TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- État Yjs du canevas d'un projet (mise à jour v1 complète).
CREATE TABLE IF NOT EXISTS canvas_docs (
    project_id  UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    state       BYTEA NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
