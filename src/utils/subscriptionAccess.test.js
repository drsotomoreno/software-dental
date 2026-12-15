import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isUnpaidSessionAllowedPath,
  normalizeAppPath,
  postAuthDestination,
  userNeedsWelcome,
} from './subscriptionAccess.ts'

test('normalizeAppPath quita barras finales', () => {
  assert.equal(normalizeAppPath('/demo/'), '/demo')
  assert.equal(normalizeAppPath('/'), '/')
})

test('isUnpaidSessionAllowedPath abre demo, prueba, planes y perfil', () => {
  for (const path of [
    '/demo',
    '/welcome-trial',
    '/suscripcion',
    '/perfil',
    '/planes',
    '/subscription-plans',
    '/subscription-plans/',
    '/activar',
  ]) {
    assert.equal(isUnpaidSessionAllowedPath(path), true, path)
  }
})

test('isUnpaidSessionAllowedPath bloquea consultorio clínico', () => {
  for (const path of ['/app', '/pacientes', '/agenda', '/rips', '/usuarios']) {
    assert.equal(isUnpaidSessionAllowedPath(path), false, path)
  }
})

test('postAuthDestination manda cuentas pendientes a /demo', () => {
  const unpaid = {
    id: 'u1',
    email: 'demo@example.com',
    estado_pago: 'pendiente',
    plan: null,
    fecha_vencimiento: null,
  }
  assert.equal(userNeedsWelcome(unpaid), true)
  assert.equal(postAuthDestination(unpaid, '/app'), '/demo')
})
