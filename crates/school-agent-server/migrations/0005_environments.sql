-- Les espaces de travail référencent le registre, sans dupliquer les connexions.
CREATE TABLE environments (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  source_key TEXT UNIQUE,
  kind TEXT NOT NULL,
  capabilities JSONB NOT NULL DEFAULT '[]',
  revision BIGINT NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ,
  error TEXT
);
CREATE TABLE project_environments (
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
  environment_id UUID REFERENCES environments(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, environment_id)
);
