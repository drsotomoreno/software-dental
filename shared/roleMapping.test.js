import assert from 'node:assert/strict'
import test from 'node:test'
import {
  normalizeCanonicalRole,
  roleGrantsClinicalOdontologo,
} from './roleMapping.js'

test('mapea roles Postgres a canónicos UI', () => {
  assert.equal(normalizeCanonicalRole('TITULAR'), 'admin')
  assert.equal(normalizeCanonicalRole('titular'), 'admin')
  assert.equal(normalizeCanonicalRole('COLABORADOR_CLINICO'), 'odontologo')
  assert.equal(normalizeCanonicalRole('COLABORADOR_ADMIN'), 'recepcion')
})

test('roles canónicos y legacy se preservan', () => {
  assert.equal(normalizeCanonicalRole('superadmin'), 'superadmin')
  assert.equal(normalizeCanonicalRole('admin'), 'admin')
  assert.equal(normalizeCanonicalRole('administrador'), 'admin')
  assert.equal(normalizeCanonicalRole('odontologo'), 'odontologo')
  assert.equal(normalizeCanonicalRole('recepcion'), 'recepcion')
  assert.equal(normalizeCanonicalRole('auxiliar'), 'recepcion')
  assert.equal(normalizeCanonicalRole('assistant'), 'recepcion')
})

test('desconocidos y vacíos no caen en odontólogo', () => {
  assert.equal(normalizeCanonicalRole(''), 'recepcion')
  assert.equal(normalizeCanonicalRole(undefined), 'recepcion')
  assert.equal(normalizeCanonicalRole(null), 'recepcion')
  assert.equal(normalizeCanonicalRole('rol-inventado'), 'recepcion')
  assert.equal(normalizeCanonicalRole('COLABORADOR'), 'recepcion')
})

test('COLABORADOR_ADMIN no otorga clínica de odontólogo', () => {
  assert.equal(roleGrantsClinicalOdontologo('COLABORADOR_ADMIN'), false)
  assert.equal(roleGrantsClinicalOdontologo('recepcion'), false)
  assert.equal(roleGrantsClinicalOdontologo('unknown'), false)
  assert.equal(roleGrantsClinicalOdontologo('COLABORADOR_CLINICO'), true)
  assert.equal(roleGrantsClinicalOdontologo('odontologo'), true)
  assert.equal(roleGrantsClinicalOdontologo('TITULAR'), true)
  assert.equal(roleGrantsClinicalOdontologo('admin'), true)
})
