-- Teléfono de contacto de la clínica (E.164 dígitos) para wa.me en mensajes
-- automáticos. La línea Meta de envío puede ser la plataforma (env) o propia.
-- Idempotente.

ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS whatsapp_contact_phone VARCHAR(32);

COMMENT ON COLUMN clinicas.whatsapp_contact_phone IS
  'Celular de la clínica/odontólogo en dígitos E.164 (sin +). Solo esto basta para activar envíos vía Cloud API plataforma; se usa en https://wa.me/<telefono>.';

CREATE INDEX IF NOT EXISTS idx_clinicas_whatsapp_contact_phone
  ON clinicas (whatsapp_contact_phone)
  WHERE whatsapp_contact_phone IS NOT NULL AND btrim(whatsapp_contact_phone) <> '';
