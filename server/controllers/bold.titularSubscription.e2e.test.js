/**
 * E2E local aislado: titular de prueba → Bold integrity (nomad + plan-pioneros)
 * → webhook APPROVED → estado_pago activo → reenvío idempotente → cleanup.
 *
 * No llama a producción ni usa la cuenta superadmin. Usa el store local
 * (subscription-users / bold-orders) con un correo efímero que se borra al final.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// Claves de prueba (solo para firma local). No son secretos de producción.
process.env.BOLD_API_KEY = process.env.BOLD_API_KEY?.trim() || 'test_bold_api_key_e2e_xxxxxxxx'
process.env.BOLD_SECRET_KEY = process.env.BOLD_SECRET_KEY?.trim() || 'test_bold_secret_e2e_yy'
process.env.VITE_BOLD_API_KEY = process.env.VITE_BOLD_API_KEY?.trim() || process.env.BOLD_API_KEY

const DIR = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = join(DIR, '../data')
const ORDERS_FILE = join(DATA_DIR, 'bold-orders.json')

const {
  createBoldIntegrity,
  boldPaymentsWebhook,
} = await import('./bold.controller.js')
const { getSubscriptionStatus } = await import('./subscription.controller.js')
const {
  registerSubscriptionUser,
  issueSessionForStoredUser,
  deleteSubscriptionUserByEmail,
  resolveSubscriptionSession,
} = await import('../services/subscriptionAuthStore.js')
const { normalizePaidPlanId } = await import('../../shared/subscriptionPlans.js')

const TEST_EMAIL = `bold-e2e-titular-${Date.now()}@example.test`
const TEST_PHONE = '3005550199'
const TEST_PASSWORD = 'TestBoldE2E-50k!'
const SECRET = String(process.env.BOLD_SECRET_KEY).trim()

function integrityHash(orderId, amountStr, secretKey) {
  return createHash('sha256').update(`${orderId}${amountStr}COP${secretKey}`, 'utf8').digest('hex')
}

function mockRes() {
  const out = { statusCode: 200, body: null }
  return {
    out,
    status(code) {
      out.statusCode = code
      return this
    },
    json(payload) {
      out.body = payload
      return this
    },
  }
}

function authReq(token, body = {}) {
  return {
    headers: {
      authorization: `Bearer ${token}`,
      'x-client-email': TEST_EMAIL,
    },
    body,
  }
}

async function pruneTestOrders(userId) {
  try {
    const raw = await readFile(ORDERS_FILE, 'utf8')
    const store = JSON.parse(raw)
    const orders = Array.isArray(store.orders) ? store.orders : []
    const kept = orders.filter((o) => String(o.userId) !== String(userId))
    const keptIds = new Set(kept.map((o) => o.paymentId).filter(Boolean))
    const processed = Array.isArray(store.processedPaymentIds)
      ? store.processedPaymentIds.filter((id) => keptIds.has(id) || !String(id).startsWith('pay_e2e_'))
      : []
    await mkdir(DATA_DIR, { recursive: true })
    await writeFile(
      ORDERS_FILE,
      JSON.stringify({ orders: kept, processedPaymentIds: processed }, null, 2),
      'utf8',
    )
  } catch (error) {
    if (error && error.code !== 'ENOENT') throw error
  }
}

test('E2E titular Plan Pioneros: integrity + webhook + idempotencia + cleanup', async (t) => {
  let userId = null
  let token = null

  t.after(async () => {
    if (userId) await pruneTestOrders(userId)
    await deleteSubscriptionUserByEmail(TEST_EMAIL)
  })

  // 1) Titular aislado (rol admin, clinicId = id)
  const registered = await registerSubscriptionUser({
    nombre: 'Titular Bold E2E',
    email: TEST_EMAIL,
    password: TEST_PASSWORD,
    phone_number: TEST_PHONE,
    email_verified: true,
    whatsapp_verified: true,
    verifiedRegistration: true,
  })
  assert.equal(registered.ok, true, registered.error || 'registro falló')
  userId = registered.user.id
  assert.equal(String(registered.user.clinicId || registered.user.id), String(userId))
  assert.equal(registered.user.estado_pago, 'pendiente')

  const session = await issueSessionForStoredUser(userId)
  assert.equal(session.ok, true, session.error || 'sesión falló')
  token = session.token
  assert.ok(token)

  // 2) Integrity para nomad y plan-pioneros → 200 + firma SHA-256 válida
  const orderIds = []
  for (const planId of ['nomad', 'plan-pioneros']) {
    const res = mockRes()
    await createBoldIntegrity(authReq(token, { planId }), res)
    assert.equal(res.out.statusCode, 200, `integrity ${planId}: ${JSON.stringify(res.out.body)}`)
    assert.equal(res.out.body?.ok, true)
    assert.equal(String(res.out.body.amount), '50000')
    assert.equal(res.out.body.currency, 'COP')
    assert.ok(res.out.body.orderId)
    assert.equal(res.out.body.integritySignature.length, 64)
    const expected = integrityHash(res.out.body.orderId, String(res.out.body.amount), SECRET)
    assert.equal(res.out.body.integritySignature, expected)
    assert.equal(normalizePaidPlanId(planId), 'nomad')
    orderIds.push(res.out.body.orderId)
  }

  // Usar la orden del alias marketing (plan-pioneros) para el webhook
  const orderId = orderIds[1]
  const paymentId = `pay_e2e_${Date.now()}`

  // 3) Webhook APPROVED → estado_pago activo
  const webhookRes = mockRes()
  await boldPaymentsWebhook(
    {
      headers: {},
      body: {
        status: 'APPROVED',
        orderId,
        paymentId,
        data: {
          status: 'APPROVED',
          order_id: orderId,
          payment_id: paymentId,
        },
      },
    },
    webhookRes,
  )
  assert.equal(webhookRes.out.statusCode, 200, JSON.stringify(webhookRes.out.body))
  assert.equal(webhookRes.out.body?.ok, true)
  assert.equal(webhookRes.out.body?.planId, 'nomad')
  assert.ok(webhookRes.out.body?.expiresAt)

  const after = await resolveSubscriptionSession(token, { email: TEST_EMAIL, userId })
  assert.ok(after?.user)
  assert.equal(after.user.estado_pago, 'activo')
  assert.equal(after.user.plan, 'nomad')

  const subRes = mockRes()
  await getSubscriptionStatus(authReq(token), subRes)
  assert.equal(subRes.out.statusCode, 200, JSON.stringify(subRes.out.body))
  assert.equal(subRes.out.body?.user?.estado_pago, 'activo')
  assert.equal(subRes.out.body?.user?.plan, 'nomad')

  // 4) Reenvío idempotente del mismo evento
  const replayRes = mockRes()
  await boldPaymentsWebhook(
    {
      headers: {},
      body: {
        status: 'APPROVED',
        orderId,
        paymentId,
        data: { status: 'APPROVED', order_id: orderId, payment_id: paymentId },
      },
    },
    replayRes,
  )
  assert.equal(replayRes.out.statusCode, 200, JSON.stringify(replayRes.out.body))
  assert.equal(replayRes.out.body?.ok, true)
  assert.equal(replayRes.out.body?.duplicate, true)

  const afterReplay = await resolveSubscriptionSession(token, { email: TEST_EMAIL, userId })
  assert.equal(afterReplay.user.estado_pago, 'activo')
  assert.equal(afterReplay.user.plan, 'nomad')
})
