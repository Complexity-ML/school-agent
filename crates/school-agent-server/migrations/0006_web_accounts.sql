-- Connexion à l'interface web : sessions, connexion Google / GitHub, administrateur,
-- et projets rattachés à un compte (privés par défaut).

ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT false;
-- Vrai quand l'adresse a été prouvée (Google, GitHub) ou fixée par l'exploitant (admin).
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT UNIQUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS github_id TEXT UNIQUE;

-- Sessions du navigateur (cookie HttpOnly). Seul le hash du jeton est stocké.
CREATE TABLE IF NOT EXISTS web_sessions (
    token_hash  TEXT PRIMARY KEY,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at  TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS web_sessions_user ON web_sessions(user_id);

-- Propriétaire et visibilité : « private » (propriétaire et admins) ou « demo » (tout compte connecté).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('private', 'demo'));
-- Les projets créés avant les comptes deviennent des projets de démonstration partagés.
UPDATE projects SET visibility = 'demo' WHERE owner_id IS NULL;
