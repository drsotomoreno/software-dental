import assert from 'node:assert/strict'
import test from 'node:test'

process.env.SUPERADMIN_PASSWORD = 'test-master-pass-for-unit'

const {
  MASTER_EMAIL,
  accountPasswordMatches,
  hashPasswordSha256,
  isFabricatedMasterToken,
  isMasterCredentials,
} = await import('./subscriptionAuthStore.js')

test('la clave maestra de entorno sirve para firmar en la cuenta maestra', () => {
  const account = { email: MASTER_EMAIL, passwordHash: hashPasswordSha256('otra-clave-local') }
  assert.equal(accountPasswordMatches(account, process.env.SUPERADMIN_PASSWORD), true)
  assert.equal(accountPasswordMatches(account, `${process.env.SUPERADMIN_PASSWORD} `), true)
})

test('otra cuenta no firma con la clave del titular', () => {
  const account = {
    email: 'otro@clinica.co',
    passwordHash: hashPasswordSha256('clave-propia-8'),
  }
  assert.equal(accountPasswordMatches(account, process.env.SUPERADMIN_PASSWORD), false)
  assert.equal(accountPasswordMatches(account, 'clave-propia-8'), true)
  assert.equal(accountPasswordMatches(account, 'clave-incorrecta'), false)
})

test('isMasterCredentials solo acepta correo maestro + secreto de entorno', () => {
  assert.equal(isMasterCredentials(MASTER_EMAIL, process.env.SUPERADMIN_PASSWORD), true)
  assert.equal(isMasterCredentials('otro@clinica.co', process.env.SUPERADMIN_PASSWORD), false)
  assert.equal(isMasterCredentials(MASTER_EMAIL, 'clave-incorrecta'), false)
})

test('tokens fabricados en el cliente se rechazan', () => {
  assert.equal(isFabricatedMasterToken('superadmin-local-123'), true)
  assert.equal(isFabricatedMasterToken('superadmin-master'), true)
  assert.equal(isFabricatedMasterToken('eyJhbGciOiJIUzI1NiJ9.payload.sig'), false)
})
