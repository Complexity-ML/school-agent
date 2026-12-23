-- Comptes School Agent et serveur OAuth 2.1 pour le connecteur MCP (Claude, ChatGPT).
CREATE TABLE IF NOT EXISTS users (
    id             UUID PRIMARY KEY,
    email          TEXT NOT NULL UNIQUE,
    password_hash  TEXT NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Clients OAuth enregistrés dynamiquement (RFC 7591) : clients publics, PKCE obligatoire.
CREATE TABLE IF NOT EXISTS oauth_clients (
    id             TEXT PRIMARY KEY,
    name           TEXT,
    redirect_uris  JSONB NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Codes d'autorisation (10 minutes, usage unique).
CREATE TABLE IF NOT EXISTS oauth_codes (
    code_hash       TEXT PRIMARY KEY,
    client_id       TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    redirect_uri    TEXT NOT NULL,
    code_challenge  TEXT NOT NULL,
    resource        TEXT,
    scope           TEXT NOT NULL,
    expires_at      TIMESTAMPTZ NOT NULL
);

-- Jetons d'accès (1 h) et de rafraîchissement (30 jours, renouvelés à chaque usage). Seul le hash est stocké.
CREATE TABLE IF NOT EXISTS oauth_tokens (
    token_hash  TEXT PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
    client_id   TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope       TEXT NOT NULL,
    resource    TEXT,
    expires_at  TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS oauth_tokens_expiry ON oauth_tokens(expires_at);

-- Exécutions proposées par un assistant (Claude, ChatGPT) : un humain les valide dans School Agent.
CREATE TABLE IF NOT EXISTS proposals (
    id          UUID PRIMARY KEY,
    project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    trigger     TEXT NOT NULL,
    payload     JSONB NOT NULL,
    reason      TEXT NOT NULL,
    proposed_by TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending',
    run_id      UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    decided_at  TIMESTAMPTZ
);
