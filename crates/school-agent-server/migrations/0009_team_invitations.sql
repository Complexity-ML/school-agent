ALTER TABLE mcp_grants ADD COLUMN can_manage boolean NOT NULL DEFAULT false;
CREATE TABLE team_invitations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 team_id uuid NOT NULL REFERENCES teams ON DELETE CASCADE,
 recipient uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 sender uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 role text NOT NULL CHECK(role IN ('reader','editor','admin')),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days',
 UNIQUE(team_id,recipient)
);
CREATE INDEX team_invitation_recipient ON team_invitations(recipient);
ALTER TABLE mcp_grants ADD COLUMN can_bounds boolean NOT NULL DEFAULT false;
CREATE TABLE batch_reviews(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
 run_id uuid NOT NULL REFERENCES runs ON DELETE CASCADE,
 card_id text NOT NULL,
 batch integer NOT NULL,
 evidence jsonb NOT NULL,
 recommendation jsonb,
 decision text,
 decided_by uuid REFERENCES users ON DELETE SET NULL,
 client text,
 reason text,
 created_at timestamptz NOT NULL DEFAULT now(),
 decided_at timestamptz,
 UNIQUE(run_id,card_id,batch)
);
CREATE INDEX reviews_project ON batch_reviews(project_id,created_at DESC);
