-- Instantané des zones du plan, y compris les abonnements sans fil manuel.
ALTER TABLE runs ADD COLUMN zone_ids TEXT[] NOT NULL DEFAULT '{}';
UPDATE runs SET zone_ids = ARRAY[zone_id] WHERE zone_id IS NOT NULL;
