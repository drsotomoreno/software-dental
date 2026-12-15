/**
 * Guard: /api/login distingue cuenta inexistente vs contraseña incorrecta.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const storeSrc = readFileSync(join(here, 'subscriptionAuthStore.js'), 'utf8')
const routesSrc = readFileSync(join(here, '../routes/auth.routes.js'), 'utf8')

test('loginSubscriptionUser emite ACCOUNT_NOT_FOUND e INVALID_PASSWORD', () => {
  assert.match(storeSrc, /code:\s*'ACCOUNT_NOT_FOUND'/)
  assert.match(storeSrc, /code:\s*'INVALID_PASSWORD'/)
  assert.match(storeSrc, /No hay una cuenta registrada con ese correo o cédula/)
  assert.match(storeSrc, /La contraseña ingresada es incorrecta/)
  assert.doesNotMatch(
    storeSrc.match(/if \(userIndex === -1\) \{[\s\S]*?return \{[\s\S]*?\n  \}/)?.[0] || '',
    /Correo\/cédula o contraseña incorrectos/,
  )
})

test('POST /login reenvía code al cliente', () => {
  assert.match(routesSrc, /code:\s*result\.code/)
})
