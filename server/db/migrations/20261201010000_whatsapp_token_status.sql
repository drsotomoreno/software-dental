-- Estado del token Meta propio de la clínica (vencido / ok).
-- Idempotente para AWS RDS / Postgres local.

ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS whatsapp_token_status VARCHAR(32);
ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS whatsapp_token_error_at TIMESTAMP WITH TIME ZONE;

COMMENT ON COLUMN clinicas.whatsapp_token_status IS
  'ok | expired | NULL. expired = token propio inválido (Meta 401/190); envío usa plataforma.';
COMMENT ON COLUMN clinicas.whatsapp_token_error_at IS
  'Última vez que Meta rechazó el token propio de la clínica (401/code 190).';
