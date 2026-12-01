/**
 * Lógica pura del motor de recordatorios / inasistencias / sesiones chatbot.
 * Separada para tests unitarios sin Postgres ni Graph API.
 */

export const REMINDER_24H_DELAY_MS = (23 * 60 + 45) * 60 * 1000
/** Piso: no enviar cita_48h si quedan menos de 25h (evitar "pasado mañana" para citas de mañana/hoy). */
export const REMINDER_48H_MIN_LEAD_MS = 25 * 60 * 60 * 1000
/** Techo de la ventana cita_48h. */
export const REMINDER_48H_MAX_LEAD_MS = 48 * 60 * 60 * 1000
/** Horizonte directo de cita_24h cuando no hubo (o no aplica) el 48h. */
export const REMINDER_24H_HORIZON_MS = 24 * 60 * 60 * 1000
export const NO_SHOW_STEP1_DELAY_MS = 24 * 60 * 60 * 1000
export const NO_SHOW_STEP2_DELAY_MS = 6 * 24 * 60 * 60 * 1000
export const CHATBOT_WINDOW_MS = 24 * 60 * 60 * 1000

export const TEMPLATE_CITA_48H = 'cita_48h'
export const TEMPLATE_CITA_24H = 'cita_24h'
export const TEMPLATE_NO_SHOW_D1 = 'inasistencia_dia_siguiente'
export const TEMPLATE_NO_SHOW_WEEK = 'inasistencia_semanal'

const NO_SHOW_STATUSES = new Set(['no_asistio', 'no_show', 'no-show', 'inasistencia'])

export function isNoShowStatus(status) {
  return NO_SHOW_STATUSES.has(String(status || '').trim().toLowerCase())
}

export function isFutureAppointmentStatus(status) {
  const s = String(status || '').trim().toLowerCase()
  if (!s) return true
  if (isNoShowStatus(s)) return false
  if (['cancelada', 'cancelled', 'completada', 'completed', 'deleted'].includes(s)) return false
  return true
}

/**
 * Elegible para plantilla 48h: start_time en [now+25h, now+48h], aún no enviada ni confirmada.
 * Citas con <25h de anticipación omiten cita_48h (pasan directo al flujo 24h).
 */
export function isEligibleFor48hReminder(appointment, now = new Date()) {
  if (!appointment) return false
  if (appointment.reminder_48h_sent_at) return false
  if (appointment.confirmed_by_patient === true) return false
  if (!isFutureAppointmentStatus(appointment.status)) return false
  const start = Date.parse(String(appointment.start_time || appointment.startTime || ''))
  if (!Number.isFinite(start)) return false
  const t = now.getTime()
  const minLead = t + REMINDER_48H_MIN_LEAD_MS
  const maxLead = t + REMINDER_48H_MAX_LEAD_MS
  return start >= minLead && start <= maxLead
}

/**
 * Elegible para plantilla 24h si aún no se envió ni confirmó y:
 *  A) start_time en (now, now+24h] — incluye citas agendadas con <25h (sin 48h), o
 *  B) reminder_48h_sent_at <= now - 23h45m (ahorro de ventana Meta tras el 48h).
 * No exige reminder_48h_sent_at: puede ser NULL.
 */
export function isEligibleFor24hReminder(appointment, now = new Date()) {
  if (!appointment) return false
  if (appointment.reminder_24h_sent_at) return false
  if (appointment.confirmed_by_patient === true) return false
  if (!isFutureAppointmentStatus(appointment.status)) return false
  const start = Date.parse(String(appointment.start_time || appointment.startTime || ''))
  if (!Number.isFinite(start)) return false
  const t = now.getTime()
  if (start <= t) return false

  // Camino A: dentro de las próximas 24h (cita corta / sin 48h previo).
  if (start <= t + REMINDER_24H_HORIZON_MS) return true

  // Camino B: ya salió el 48h y pasó el delay de ventana Meta.
  if (!appointment.reminder_48h_sent_at) return false
  const sent = Date.parse(String(appointment.reminder_48h_sent_at))
  if (!Number.isFinite(sent)) return false
  return sent <= t - REMINDER_24H_DELAY_MS
}

/**
 * Transición de follow-up tras un envío exitoso (o DRY_RUN acreditado).
 * step 1 → step 2 + next_send +6 días
 * step 2 → pending_manual_call
 */
export function nextNoShowFollowupAfterSend(step, now = new Date()) {
  const current = Number(step) || 1
  if (current <= 1) {
    return {
      step: 2,
      status: 'active',
      next_send_at: new Date(now.getTime() + NO_SHOW_STEP2_DELAY_MS).toISOString(),
      last_attempt_at: now.toISOString(),
    }
  }
  return {
    step: 2,
    status: 'pending_manual_call',
    next_send_at: null,
    last_attempt_at: now.toISOString(),
  }
}

export function noShowInitialFollowup(missedStartTime, now = new Date()) {
  const missed = Date.parse(String(missedStartTime || ''))
  const base = Number.isFinite(missed) ? missed : now.getTime()
  return {
    step: 1,
    status: 'active',
    next_send_at: new Date(base + NO_SHOW_STEP1_DELAY_MS).toISOString(),
  }
}

/**
 * ¿Hay que descontar 1 sesión de chatbot?
 * false si la ventana 24h sigue abierta.
 */
export function shouldDebitChatbotSession(session, now = new Date()) {
  if (!session?.window_expires_at) return true
  const expires = Date.parse(String(session.window_expires_at))
  if (!Number.isFinite(expires)) return true
  return expires <= now.getTime()
}

export function nextChatbotWindowExpiresAt(now = new Date()) {
  return new Date(now.getTime() + CHATBOT_WINDOW_MS).toISOString()
}

/**
 * Gate del cron / webhook: suscripción paga + saldo.
 */
export function canSpendReminderCredit({ paidSubscription, remindersBalance }) {
  if (!paidSubscription) {
    return { ok: false, code: 'WHATSAPP_PAID_SUBSCRIPTION_REQUIRED' }
  }
  if (!(Number(remindersBalance) > 0)) {
    return { ok: false, code: 'REMINDERS_BALANCE_EMPTY' }
  }
  return { ok: true }
}

export function canOpenChatbotSession({
  paidSubscription,
  chatbotEnabled,
  chatbotSessionsBalance,
  existingSession,
  now = new Date(),
}) {
  if (!paidSubscription) {
    return { ok: false, code: 'WHATSAPP_PAID_SUBSCRIPTION_REQUIRED', debit: false }
  }
  if (!chatbotEnabled) {
    return { ok: false, code: 'CHATBOT_DISABLED', debit: false }
  }
  if (!shouldDebitChatbotSession(existingSession, now)) {
    return { ok: true, debit: false, reuseWindow: true }
  }
  if (!(Number(chatbotSessionsBalance) > 0)) {
    return { ok: false, code: 'CHATBOT_SESSIONS_BALANCE_EMPTY', debit: false }
  }
  return { ok: true, debit: true, reuseWindow: false }
}

/**
 * Contrato HSM aprobado (cita_48h / cita_24h / inasistencia_*):
 * - body: exactamente `expectedCount` variables de texto, en orden.
 * - No se filtran vacíos: se rellenan con fallback para no alterar el conteo
 *   que Meta exige (evita error de parámetros faltantes/sobrantes).
 */
export function templateBodyComponents(texts = [], { expectedCount = 2, fallbacks = [] } = {}) {
  const count = Math.max(0, Number(expectedCount) || 0)
  const source = Array.isArray(texts) ? texts : []
  const defaults = Array.isArray(fallbacks) ? fallbacks : []
  const parameters = []
  for (let i = 0; i < count; i += 1) {
    const raw = source[i] != null && String(source[i]).trim() ? String(source[i]).trim() : ''
    const fallback =
      defaults[i] != null && String(defaults[i]).trim()
        ? String(defaults[i]).trim()
        : i === 0
          ? 'paciente'
          : 'su cita'
    parameters.push({
      type: 'text',
      text: (raw || fallback).slice(0, 1024),
    })
  }
  if (!parameters.length) return []
  return [{ type: 'body', parameters }]
}

/**
 * Botón URL dinámico de plantilla (ej. base `https://wa.me/` + {{1}} = dígitos E.164).
 * Solo incluir si la plantilla en Meta tiene ese botón; de lo contrario Meta rechaza.
 *
 * @param {{ phoneDigits: string, buttonIndex?: number|string }} args
 */
export function templateWaMeUrlButtonComponent({ phoneDigits, buttonIndex = 0 } = {}) {
  let digits = String(phoneDigits || '').replace(/\D/g, '')
  if (digits.length === 10 && digits.startsWith('3')) digits = `57${digits}`
  if (!digits || digits.length < 10) return null
  const index = String(buttonIndex ?? '0').trim()
  if (!/^\d+$/.test(index)) return null
  return {
    type: 'button',
    sub_type: 'url',
    index,
    parameters: [{ type: 'text', text: digits.slice(0, 64) }],
  }
}

/**
 * Arma components de recordatorio: body fijo (2 vars) + botón URL wa.me opcional.
 * El nombre de clínica / enlace completo van en mensaje de texto de seguimiento
 * (ventana abierta tras la plantilla), no como 3.er body param.
 */
export function buildReminderTemplateComponents({
  patientName,
  appointmentWhen,
  clinicContactPhone,
  includeWaMeUrlButton = null,
  waMeButtonIndex = null,
} = {}) {
  const components = templateBodyComponents([patientName, appointmentWhen], {
    expectedCount: 2,
    fallbacks: ['paciente', 'su cita'],
  })

  const envFlag = String(process.env.WHATSAPP_TEMPLATE_WA_ME_BUTTON ?? '')
    .trim()
    .toLowerCase()
  const envIndex = String(process.env.WHATSAPP_TEMPLATE_WA_ME_BUTTON_INDEX ?? '').trim()
  const enabled =
    includeWaMeUrlButton === true ||
    (includeWaMeUrlButton == null &&
      (envFlag === '1' || envFlag === 'true' || envFlag === 'yes' || /^\d+$/.test(envIndex)))
  if (!enabled) return components

  const index =
    waMeButtonIndex != null
      ? waMeButtonIndex
      : /^\d+$/.test(envIndex)
        ? envIndex
        : 0
  const button = templateWaMeUrlButtonComponent({
    phoneDigits: clinicContactPhone,
    buttonIndex: index,
  })
  if (button) components.push(button)
  return components
}
