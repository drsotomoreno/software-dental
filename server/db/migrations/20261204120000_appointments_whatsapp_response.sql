-- Respuesta del paciente a recordatorios WhatsApp (confirmar / pedir reagendar).
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS whatsapp_response_status VARCHAR(32);

ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS whatsapp_response_at TIMESTAMP WITH TIME ZONE;

COMMENT ON COLUMN appointments.whatsapp_response_status IS
  'confirmed | reschedule_requested | NULL si aún no respondió al recordatorio.';
COMMENT ON COLUMN appointments.whatsapp_response_at IS
  'Timestamp de la última respuesta del paciente vía WhatsApp.';
