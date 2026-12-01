import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildReminderTemplateComponents,
  canOpenChatbotSession,
  canSpendReminderCredit,
  isEligibleFor24hReminder,
  isEligibleFor48hReminder,
  nextNoShowFollowupAfterSend,
  REMINDER_24H_DELAY_MS,
  shouldDebitChatbotSession,
  templateBodyComponents,
  templateWaMeUrlButtonComponent,
} from './whatsappRemindersLogic.js'
import { hasActivePaidSubscription } from '../../shared/whatsappPackages.js'
import { isValidWhatsappRecipient, resolveSendMode } from './metaWhatsappClient.js'
import { appointmentFieldsFromSync } from './whatsappAppointmentSync.js'

test('ventana 23h 45m tras 48h: elegible aunque start_time > 24h', () => {
  const now = new Date('2026-11-24T18:00:00.000Z')
  // Cita aún a ~30h: camino A (horizonte 24h) no aplica; solo el delay post-48h.
  const base = {
    reminder_24h_sent_at: null,
    confirmed_by_patient: false,
    status: 'programada',
    start_time: new Date(now.getTime() + 30 * 60 * 60 * 1000).toISOString(),
  }
  const tooRecent = {
    ...base,
    reminder_48h_sent_at: new Date(now.getTime() - (23 * 60 + 30) * 60 * 1000).toISOString(),
  }
  assert.equal(isEligibleFor24hReminder(tooRecent, now), false)

  const due = {
    ...base,
    reminder_48h_sent_at: new Date(now.getTime() - REMINDER_24H_DELAY_MS).toISOString(),
  }
  assert.equal(isEligibleFor24hReminder(due, now), true)

  assert.equal(
    isEligibleFor24hReminder({ ...due, confirmed_by_patient: true }, now),
    false,
    'si ya confirmó, no gasta el segundo crédito',
  )
  assert.equal(
    isEligibleFor24hReminder({ ...due, reminder_24h_sent_at: now.toISOString() }, now),
    false,
  )
})

test('cita con >48h de anticipación: 48h en ventana 25–48h; 24h vía delay Meta', () => {
  const now = new Date('2026-11-24T12:00:00.000Z')
  const in48hWindow = {
    reminder_48h_sent_at: null,
    reminder_24h_sent_at: null,
    confirmed_by_patient: false,
    status: 'programada',
    start_time: new Date(now.getTime() + 30 * 60 * 60 * 1000).toISOString(),
  }
  assert.equal(isEligibleFor48hReminder(in48hWindow, now), true)
  assert.equal(
    isEligibleFor24hReminder(in48hWindow, now),
    false,
    'a 30h sin 48h previo no dispara cita_24h',
  )

  assert.equal(
    isEligibleFor48hReminder(
      {
        ...in48hWindow,
        start_time: new Date(now.getTime() + 50 * 60 * 60 * 1000).toISOString(),
      },
      now,
    ),
    false,
    'más de 48h: aún no entra a la ventana cita_48h',
  )

  // Tras enviar 48h y esperar 23h45m, con cita todavía >24h → camino B.
  const after48hWindow = {
    ...in48hWindow,
    reminder_48h_sent_at: new Date(now.getTime() - REMINDER_24H_DELAY_MS).toISOString(),
    start_time: new Date(now.getTime() + 30 * 60 * 60 * 1000).toISOString(),
  }
  assert.equal(isEligibleFor24hReminder(after48hWindow, now), true)
})

test('cita <25h (ej. jhon bueno): omite cita_48h y permite cita_24h sin 48h previo', () => {
  const now = new Date('2026-12-01T20:00:00.000Z')
  // ~20h de anticipación — caso típico agenda de un día para otro.
  const shortLead = {
    reminder_48h_sent_at: null,
    reminder_24h_sent_at: null,
    confirmed_by_patient: false,
    status: 'programada',
    start_time: new Date(now.getTime() + 20 * 60 * 60 * 1000).toISOString(),
  }
  assert.equal(
    isEligibleFor48hReminder(shortLead, now),
    false,
    'menos de 25h: no enviar aviso de "pasado mañana"',
  )
  assert.equal(
    isEligibleFor24hReminder(shortLead, now),
    true,
    'cita_24h no exige reminder_48h_sent_at',
  )

  // Exactamente en el piso 25h: sí entra a 48h; aún no a horizonte 24h.
  const at25h = {
    ...shortLead,
    start_time: new Date(now.getTime() + 25 * 60 * 60 * 1000).toISOString(),
  }
  assert.equal(isEligibleFor48hReminder(at25h, now), true)
  assert.equal(isEligibleFor24hReminder(at25h, now), false)

  // Dentro de 24h con 48h NULL: solo 24h.
  const within24h = {
    ...shortLead,
    start_time: new Date(now.getTime() + 10 * 60 * 60 * 1000).toISOString(),
  }
  assert.equal(isEligibleFor48hReminder(within24h, now), false)
  assert.equal(isEligibleFor24hReminder(within24h, now), true)
})

test('step 2 tras envío pasa a pending_manual_call', () => {
  const now = new Date('2026-11-24T12:00:00.000Z')
  const afterStep1 = nextNoShowFollowupAfterSend(1, now)
  assert.equal(afterStep1.step, 2)
  assert.equal(afterStep1.status, 'active')
  assert.ok(afterStep1.next_send_at)

  const afterStep2 = nextNoShowFollowupAfterSend(2, now)
  assert.equal(afterStep2.step, 2)
  assert.equal(afterStep2.status, 'pending_manual_call')
  assert.equal(afterStep2.next_send_at, null)
})

test('descuento de sesiones chatbot: reutiliza ventana 24h sin debitar', () => {
  const now = new Date('2026-11-24T12:00:00.000Z')
  const openSession = {
    window_expires_at: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
  }
  assert.equal(shouldDebitChatbotSession(openSession, now), false)

  const gateReuse = canOpenChatbotSession({
    paidSubscription: true,
    chatbotEnabled: true,
    chatbotSessionsBalance: 5,
    existingSession: openSession,
    now,
  })
  assert.equal(gateReuse.ok, true)
  assert.equal(gateReuse.debit, false)
  assert.equal(gateReuse.reuseWindow, true)

  const gateNew = canOpenChatbotSession({
    paidSubscription: true,
    chatbotEnabled: true,
    chatbotSessionsBalance: 5,
    existingSession: {
      window_expires_at: new Date(now.getTime() - 1000).toISOString(),
    },
    now,
  })
  assert.equal(gateNew.ok, true)
  assert.equal(gateNew.debit, true)

  const gateEmpty = canOpenChatbotSession({
    paidSubscription: true,
    chatbotEnabled: true,
    chatbotSessionsBalance: 0,
    existingSession: null,
    now,
  })
  assert.equal(gateEmpty.ok, false)
  assert.equal(gateEmpty.code, 'CHATBOT_SESSIONS_BALANCE_EMPTY')
})

test('bloqueo sin suscripción paga (cron y chatbot)', () => {
  assert.equal(
    hasActivePaidSubscription({
      estado_pago: 'prueba',
      plan: 'nomad',
      fecha_vencimiento: new Date(Date.now() + 86400000).toISOString(),
    }),
    false,
  )

  const spend = canSpendReminderCredit({
    paidSubscription: false,
    remindersBalance: 10,
  })
  assert.equal(spend.ok, false)
  assert.equal(spend.code, 'WHATSAPP_PAID_SUBSCRIPTION_REQUIRED')

  const chat = canOpenChatbotSession({
    paidSubscription: false,
    chatbotEnabled: true,
    chatbotSessionsBalance: 10,
    existingSession: null,
  })
  assert.equal(chat.ok, false)
  assert.equal(chat.code, 'WHATSAPP_PAID_SUBSCRIPTION_REQUIRED')
})

test('DRY_RUN cuando whatsapp_connected es false y no hay línea plataforma', () => {
  const prev = {
    WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
    WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
    META_WHATSAPP_PHONE_NUMBER_ID: process.env.META_WHATSAPP_PHONE_NUMBER_ID,
    META_WHATSAPP_TOKEN: process.env.META_WHATSAPP_TOKEN,
    WHATSAPP_DRY_RUN: process.env.WHATSAPP_DRY_RUN,
  }
  delete process.env.WHATSAPP_PHONE_NUMBER_ID
  delete process.env.WHATSAPP_ACCESS_TOKEN
  delete process.env.META_WHATSAPP_PHONE_NUMBER_ID
  delete process.env.META_WHATSAPP_TOKEN
  delete process.env.WHATSAPP_DRY_RUN
  try {
    const mode = resolveSendMode({
      whatsapp_connected: false,
      whatsapp_phone_number_id: '123',
      whatsapp_access_token: 'v1:x:y:z',
    })
    assert.equal(mode.dryRun, true)
    assert.match(mode.reason, /whatsapp_connected/)
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('token propio expired sin plataforma → dry_run clinic_token_expired', () => {
  const prev = {
    WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
    WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
    META_WHATSAPP_PHONE_NUMBER_ID: process.env.META_WHATSAPP_PHONE_NUMBER_ID,
    META_WHATSAPP_TOKEN: process.env.META_WHATSAPP_TOKEN,
    WHATSAPP_DRY_RUN: process.env.WHATSAPP_DRY_RUN,
  }
  delete process.env.WHATSAPP_PHONE_NUMBER_ID
  delete process.env.WHATSAPP_ACCESS_TOKEN
  delete process.env.META_WHATSAPP_PHONE_NUMBER_ID
  delete process.env.META_WHATSAPP_TOKEN
  delete process.env.WHATSAPP_DRY_RUN
  try {
    const mode = resolveSendMode({
      whatsapp_connected: true,
      whatsapp_phone_number_id: '123',
      whatsapp_access_token: 'v1:x:y:z',
      whatsapp_token_status: 'expired',
    })
    assert.equal(mode.dryRun, true)
    assert.match(mode.reason, /clinic_token_expired/)
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('plantilla body siempre 2 params; wa.me URL button solo bajo flag', () => {
  const body = templateBodyComponents(['', ''], { expectedCount: 2 })
  assert.equal(body.length, 1)
  assert.equal(body[0].type, 'body')
  assert.equal(body[0].parameters.length, 2)
  assert.equal(body[0].parameters[0].text, 'paciente')
  assert.equal(body[0].parameters[1].text, 'su cita')

  const withoutBtn = buildReminderTemplateComponents({
    patientName: 'Ana',
    appointmentWhen: 'mañana 10:00',
    clinicContactPhone: '573001234567',
    includeWaMeUrlButton: false,
  })
  assert.equal(withoutBtn.length, 1)
  assert.equal(withoutBtn[0].parameters.length, 2)

  const withBtn = buildReminderTemplateComponents({
    patientName: 'Ana',
    appointmentWhen: 'mañana 10:00',
    clinicContactPhone: '3001234567',
    includeWaMeUrlButton: true,
    waMeButtonIndex: 0,
  })
  assert.equal(withBtn.length, 2)
  assert.equal(withBtn[1].type, 'button')
  assert.equal(withBtn[1].sub_type, 'url')
  assert.equal(withBtn[1].parameters[0].text, '573001234567')

  assert.equal(templateWaMeUrlButtonComponent({ phoneDigits: '12' }), null)
  assert.equal(isValidWhatsappRecipient('3001234567'), true)
  assert.equal(isValidWhatsappRecipient('123'), false)
  assert.equal(isValidWhatsappRecipient(''), false)
})

test('appointmentFieldsFromSync normaliza no_asistio y teléfono CO', () => {
  const fields = appointmentFieldsFromSync(
    {
      syncId: 'apt-1',
      payload: {
        patientPhone: '3001234567',
        patientName: 'Ana',
        startTime: '2026-11-25T15:00:00.000Z',
        status: 'no_asistio',
      },
    },
    'clinic:demo',
  )
  assert.equal(fields.patientPhone, '573001234567')
  assert.equal(fields.status, 'no_asistio')
  assert.equal(fields.syncId, 'apt-1')
})
