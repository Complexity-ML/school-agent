-- Infra cloud (OpenTofu) : changements prévus, appliqués une seule fois après validation.
CREATE TABLE IF NOT EXISTS infra_plans (
  id UUID PRIMARY KEY,
  environment_id UUID NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
  sealed BYTEA NOT NULL,
  summary JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  applied_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS infra_plans_env ON infra_plans(environment_id, created_at);
