-- Services ajoutés depuis l'interface : adresse, base des opérations et clé chiffrée.
ALTER TABLE environments ADD COLUMN url TEXT;
ALTER TABLE environments ADD COLUMN base_url TEXT;
ALTER TABLE environments ADD COLUMN secret BYTEA;
