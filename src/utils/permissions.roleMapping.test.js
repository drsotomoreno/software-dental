/**
 * RBAC: mapeo Postgres ↔ UI y permisos clínicos / WhatsApp.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  hasPermission,
  normalizeRole,
  resolveEffectiveRole,
} from './permissions.ts'

test('normalizeRole: COLABORADOR_ADMIN y desconocidos → recepción sin clinical.*', () => {
  assert.equal(normalizeRole('COLABORADOR_ADMIN'), 'recepcion')
  assert.equal(normalizeRole('no-existe'), 'recepcion')
  assert.equal(hasPermission('COLABORADOR_ADMIN', 'clinical.read'), false)
  assert.equal(hasPermission('COLABORADOR_ADMIN', 'clinical.write'), false)
  assert.equal(hasPermission('COLABORADOR_ADMIN', 'clinical.sign'), false)
  assert.equal(hasPermission('COLABORADOR_ADMIN', 'odontogram.write'), false)
  assert.equal(hasPermission('rol-raro', 'clinical.sign'), false)
})

test('normalizeRole: TITULAR/admin tienen whatsapp; odontólogo/recepción no', () => {
  assert.equal(normalizeRole('TITULAR'), 'admin')
  assert.equal(hasPermission('TITULAR', 'whatsapp.manage'), true)
  assert.equal(hasPermission('admin', 'whatsapp.manage'), true)
  assert.equal(hasPermission('superadmin', 'whatsapp.manage'), true)
  assert.equal(hasPermission('odontologo', 'whatsapp.manage'), false)
  assert.equal(hasPermission('COLABORADOR_CLINICO', 'whatsapp.manage'), false)
  assert.equal(hasPermission('COLABORADOR_ADMIN', 'whatsapp.manage'), false)
  assert.equal(hasPermission('recepcion', 'whatsapp.manage'), false)
})

test('normalizeRole: COLABORADOR_CLINICO conserva clínica de odontólogo', () => {
  assert.equal(normalizeRole('COLABORADOR_CLINICO'), 'odontologo')
  assert.equal(hasPermission('COLABORADOR_CLINICO', 'clinical.sign'), true)
  assert.equal(hasPermission('COLABORADOR_CLINICO', 'users.manage'), false)
})

test('resolveEffectiveRole prefiera rol API sobre Dexie obsoleto', () => {
  assert.equal(
    resolveEffectiveRole('odontologo', 'COLABORADOR_ADMIN', 'odontologo'),
    'recepcion',
  )
  assert.equal(resolveEffectiveRole('admin', 'COLABORADOR_CLINICO', null), 'odontologo')
  assert.equal(resolveEffectiveRole('odontologo', null, null), 'odontologo')
})
