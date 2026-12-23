-- Appels entrants : une adresse secrète par carte (le jeton est chiffré, on cherche par son empreinte).
CREATE TABLE IF NOT EXISTS hooks (
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  sealed BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, card_id)
);
-- Horaires : recopiés depuis le canevas à chaque sauvegarde.
CREATE TABLE IF NOT EXISTS schedules (
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL,
  cron TEXT NOT NULL,
  tz TEXT NOT NULL,
  last_fire TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, card_id)
);
