/**
 * Guard: integrity y activación deben canonicizar plan-pioneros → nomad
 * antes de firmar Bold / persistir estado_pago (evita 400 tras APPROVED).
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const DIR = dirname(fileURLToPath(import.meta.url))

test('createBoldIntegrity normaliza planId con normalizePaidPlanId', async () => {
  const src = await readFile(join(DIR, 'bold.controller.js'), 'utf8')
  assert.match(src, /normalizePaidPlanId/)
  assert.match(src, /const planId = normalizePaidPlanId\(body\.planId\)/)
  assert.doesNotMatch(
    src,
    /const planId = String\(body\.planId[\s\S]*?\)\s*\.trim\(\)\s*\.toLowerCase\(\)/,
  )
})

test('applyPaidSubscriptionActivation normaliza plan antes de PAID_PLAN_IDS', async () => {
  const src = await readFile(join(DIR, '../services/subscriptionAuthStore.js'), 'utf8')
  assert.match(src, /normalizePaidPlanId/)
  assert.match(
    src,
    /const plan = normalizePaidPlanId\(planId\)[\s\S]*?PAID_PLAN_IDS\.includes\(plan\)/,
  )
})
