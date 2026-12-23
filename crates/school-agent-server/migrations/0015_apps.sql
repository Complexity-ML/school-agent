-- Connexion en un clic (Slack, GitHub, Google, Notion) : départs en attente du retour du fournisseur.
CREATE TABLE IF NOT EXISTS app_connect_states (
  state_hash TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
