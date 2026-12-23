-- Étape exécution : exécutions Temporal, données des cartes, bac à sable cloud, bornes.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS beta_bounded BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS runs (
    id            UUID PRIMARY KEY,
    project_id    UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    workflow_id   TEXT NOT NULL,
    trigger_card  TEXT NOT NULL,
    zone_id       TEXT,
    status        TEXT NOT NULL,
    message       TEXT,
    started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS runs_project ON runs(project_id, started_at DESC);

-- Données produites par les cartes (lignes de la base, boîte d'envoi, publications d'API).
CREATE TABLE IF NOT EXISTS card_rows (
    id          BIGSERIAL PRIMARY KEY,
    project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    card_id     TEXT NOT NULL,
    data        JSONB NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS card_rows_card ON card_rows(project_id, card_id, id DESC);

-- Bac à sable cloud de la bêta « automatisation bornée » : de fausses ressources à nettoyer.
CREATE TABLE IF NOT EXISTS sandbox_resources (
    project_id   UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id           TEXT NOT NULL,
    seq          INT NOT NULL,
    kind         TEXT NOT NULL,
    name         TEXT NOT NULL,
    region       TEXT NOT NULL,
    owner        TEXT,
    in_use       BOOLEAN NOT NULL,
    state        TEXT NOT NULL,
    tags         JSONB NOT NULL DEFAULT '{}',
    monthly_eur  DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (project_id, id)
);

-- Palier courant et compteur de confiance de chaque carte Bornes.
CREATE TABLE IF NOT EXISTS bounds_state (
    project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    card_id     TEXT NOT NULL,
    state       JSONB NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, card_id)
);
