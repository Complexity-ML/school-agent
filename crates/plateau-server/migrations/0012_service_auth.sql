-- Façon d'envoyer la clé du service (jeton, en-tête nommé, paramètre d'adresse, identifiant et mot de passe).
ALTER TABLE environments ADD COLUMN IF NOT EXISTS auth JSONB;
