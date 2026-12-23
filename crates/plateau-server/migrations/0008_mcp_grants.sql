-- Une autorisation par connexion, conservée lors de la rotation des jetons.
CREATE TABLE mcp_grants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id text NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    can_edit boolean NOT NULL DEFAULT false,
    last_used_at timestamptz
);
CREATE INDEX mcp_grants_user ON mcp_grants(user_id);
INSERT INTO mcp_grants(user_id,client_id,created_at)
SELECT user_id, client_id, min(created_at) FROM oauth_tokens GROUP BY user_id,client_id;
ALTER TABLE oauth_tokens ADD COLUMN grant_id uuid REFERENCES mcp_grants(id) ON DELETE CASCADE;
UPDATE oauth_tokens t SET grant_id=g.id FROM mcp_grants g
WHERE t.user_id=g.user_id AND t.client_id=g.client_id;
ALTER TABLE oauth_tokens ALTER COLUMN grant_id SET NOT NULL;
CREATE INDEX oauth_tokens_grant ON oauth_tokens(grant_id);
