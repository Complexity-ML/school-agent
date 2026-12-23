CREATE TABLE teams (
    id uuid PRIMARY KEY,
    name text NOT NULL,
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT
);
CREATE TABLE team_members (
    team_id uuid REFERENCES teams(id) ON DELETE CASCADE,
    user_id uuid REFERENCES users(id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('admin','editor','reader')),
    PRIMARY KEY (team_id,user_id)
);
ALTER TABLE projects ADD COLUMN team_id uuid REFERENCES teams(id),
                     ADD COLUMN archived_at timestamptz;
ALTER TABLE environments ADD COLUMN owner_id uuid REFERENCES users(id) ON DELETE CASCADE;

-- Garder la démonstration la plus utilisée. Conserver les anciens canevas hors ligne.
WITH ranked AS (
    SELECT p.id, row_number() OVER (ORDER BY count(r.id) DESC,p.created_at,p.id) AS position
    FROM projects p LEFT JOIN runs r ON r.project_id=p.id
    WHERE p.visibility='demo' GROUP BY p.id
)
UPDATE projects SET visibility='private', archived_at=CASE WHEN owner_id IS NULL THEN now() END
WHERE id IN (SELECT id FROM ranked WHERE position>1);
CREATE UNIQUE INDEX one_demo ON projects(visibility) WHERE visibility='demo';

CREATE FUNCTION team_role(t uuid,u uuid) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN owner_id=u THEN 'owner' ELSE m.role END
    FROM teams LEFT JOIN team_members m ON m.team_id=teams.id AND m.user_id=u WHERE teams.id=t
$$;
CREATE FUNCTION project_role(p projects,u uuid) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN p.visibility='demo' THEN 'reader'
                WHEN p.team_id IS NOT NULL THEN team_role(p.team_id,u)
                WHEN p.owner_id=u THEN 'owner' END
$$;
CREATE FUNCTION owns_environment(e environments,u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN e.owner_id IS NULL THEN (SELECT is_admin FROM users WHERE id=u) ELSE e.owner_id=u END
$$;
CREATE FUNCTION sees_environment(e environments,u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT owns_environment(e,u) OR EXISTS (
        SELECT FROM project_environments pe JOIN projects p ON p.id=pe.project_id
        WHERE pe.environment_id=e.id AND p.archived_at IS NULL AND project_role(p,u) IS NOT NULL)
$$;
