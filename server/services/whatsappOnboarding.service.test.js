/**
 * Tests del onboarding WhatsApp de captación (ámbito plataforma/superadmin).
 * No valida débitos de clínica: ese flujo no consume saldos de tenant.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  resolveOnboardingTemplateConfig,
  sendUnpaidRegistrationOnboardingWhatsapp,
  shouldSendUnpaidOnboardingWhatsapp,
} from './whatsappOnboarding.service.js'

const DIR = dirname(fileURLToPath(import.meta.url))

function unpaidUser(overrides = {}) {
  return {
    id: 'user-unpaid-1',
    clinicId: 'user-unpaid-1',
    nombre: 'Dra. Ana',
    email: 'ana@example.com',
    phone: '3001234567',
    phone_number: '3001234567',
    estado_pago: 'pendiente',
    plan: null,
    onboarding_whatsapp_sent_at: null,
    ...overrides,
  }
}

test('shouldSend: usuario sin plan pago y con celular válido → ok', () => {
  const gate = shouldSendUnpaidOnboardingWhatsapp(unpaidUser())
  assert.equal(gate.ok, true)
  assert.equal(gate.phone, '573001234567')
})

test('shouldSend: plan pago activo se omite', () => {
  const gate = shouldSendUnpaidOnboardingWhatsapp(
    unpaidUser({
      estado_pago: 'activo',
      plan: 'nomad',
      fecha_vencimiento: new Date(Date.now() + 86400000).toISOString(),
    }),
  )
  assert.equal(gate.ok, false)
  assert.equal(gate.code, 'PAID_SUBSCRIPTION')
})

test('shouldSend: free_trial / prueba se omite como no elegible de pago pero SÍ puede onboarding', () => {
  // estado prueba → hasActivePaidSubscription=false → onboarding permitido
  const gate = shouldSendUnpaidOnboardingWhatsapp(
    unpaidUser({ estado_pago: 'prueba', plan: 'free_trial' }),
  )
  assert.equal(gate.ok, true)
})

test('shouldSend: ya enviado se omite', () => {
  const gate = shouldSendUnpaidOnboardingWhatsapp(
    unpaidUser({ onboarding_whatsapp_sent_at: '2026-12-14T10:00:00.000Z' }),
  )
  assert.equal(gate.ok, false)
  assert.equal(gate.code, 'ALREADY_SENT')
})

test('send: sin plan recibe mensaje una sola vez (segundo claim → ALREADY_SENT)', async () => {
  let claims = 0
  const sentCalls = []
  const claim = async () => {
    claims += 1
    if (claims > 1) return { ok: false, code: 'ALREADY_SENT' }
    return { ok: true, user: unpaidUser(), sentAt: new Date().toISOString() }
  }
  const sendTemplate = async (args) => {
    sentCalls.push(args)
    return { ok: true, dryRun: false, messageId: 'wamid.ONBOARDING1', source: 'platform' }
  }

  const first = await sendUnpaidRegistrationOnboardingWhatsapp(unpaidUser(), {
    claim,
    release: async () => ({ ok: true }),
    sendTemplate,
    credentials: {
      dryRun: false,
      phoneNumberId: '123',
      accessTokenPlain: 'token',
      source: 'platform',
    },
    env: {
      WHATSAPP_ONBOARDING_ENABLED: 'true',
      WHATSAPP_ONBOARDING_TEMPLATE: 'bienvenida_registro',
      WHATSAPP_ONBOARDING_LANGUAGE: 'es',
    },
  })
  assert.equal(first.ok, true)
  assert.equal(first.skipped, false)
  assert.equal(first.messageId, 'wamid.ONBOARDING1')
  assert.equal(sentCalls.length, 1)
  assert.equal(sentCalls[0].templateName, 'bienvenida_registro')
  assert.equal(sentCalls[0].languageCode, 'es')

  const second = await sendUnpaidRegistrationOnboardingWhatsapp(unpaidUser(), {
    claim,
    release: async () => ({ ok: true }),
    sendTemplate,
    credentials: {
      dryRun: false,
      phoneNumberId: '123',
      accessTokenPlain: 'token',
      source: 'platform',
    },
    env: {
      WHATSAPP_ONBOARDING_ENABLED: 'true',
      WHATSAPP_ONBOARDING_TEMPLATE: 'bienvenida_registro',
    },
  })
  assert.equal(second.ok, false)
  assert.equal(second.skipped, true)
  assert.equal(second.code, 'ALREADY_SENT')
  assert.equal(sentCalls.length, 1, 'no reenvía tras claim ALREADY_SENT')
})

test('send: usuario con plan pago se omite sin llamar a Meta', async () => {
  let claimed = false
  let sent = false
  const result = await sendUnpaidRegistrationOnboardingWhatsapp(
    unpaidUser({
      estado_pago: 'activo',
      plan: 'pro',
      fecha_vencimiento: new Date(Date.now() + 86400000).toISOString(),
    }),
    {
      claim: async () => {
        claimed = true
        return { ok: true }
      },
      sendTemplate: async () => {
        sent = true
        return { ok: true, messageId: 'x' }
      },
      env: { WHATSAPP_ONBOARDING_ENABLED: 'true', WHATSAPP_ONBOARDING_TEMPLATE: 'bienvenida_registro' },
    },
  )
  assert.equal(result.ok, false)
  assert.equal(result.skipped, true)
  assert.equal(result.code, 'PAID_SUBSCRIPTION')
  assert.equal(claimed, false)
  assert.equal(sent, false)
})

test('completeRegister dispara voidSendUnpaidOnboardingWhatsappInBackground', async () => {
  const src = await readFile(join(DIR, '../controllers/authRegister.controller.js'), 'utf8')
  assert.match(src, /voidSendUnpaidOnboardingWhatsappInBackground/)
  assert.match(src, /created\.user/)
})

test('resolveOnboardingTemplateConfig lee env', () => {
  const cfg = resolveOnboardingTemplateConfig({
    WHATSAPP_ONBOARDING_TEMPLATE: 'Mi_Bienvenida',
    WHATSAPP_ONBOARDING_LANGUAGE: 'es_CO',
    WHATSAPP_ONBOARDING_ENABLED: 'true',
  })
  assert.equal(cfg.templateName, 'mi_bienvenida')
  assert.equal(cfg.languageCode, 'es_co')
  assert.equal(cfg.enabled, true)
})
