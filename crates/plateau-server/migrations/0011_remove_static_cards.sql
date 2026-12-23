-- Les cartes statiques (Postgres, stockage, email, Slack, bac à sable cloud…) ont été retirées.
DROP TABLE IF EXISTS sandbox_resources;
DROP TABLE IF EXISTS card_rows;
-- Le projet de démonstration n'était fait que de ces cartes.
DELETE FROM projects WHERE visibility = 'demo';
