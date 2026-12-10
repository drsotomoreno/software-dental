import assert from 'node:assert/strict'
import test from 'node:test'

process.env.SUPERADMIN_PASSWORD = 'test-master-pass-for-unit'

const {
  MASTER_EMAIL,
  accountPasswordMatches,
  hashPasswordSha256,
  isFabricatedMasterToken,
  isMasterCredentials,
  keepChosenPasswordHash,
} = await import('./subscriptionAuthStore.js')

test('la clave elegida por la cuenta maestra abre y firma', () => {
  const chosen = 'clave-propia-del-maestro'
  const account = { email: MASTER_EMAIL, passwordHash: hashPasswordSha256(chosen) }
  assert.equal(accountPasswordMatches(account, chosen), true)
  assert.equal(accountPasswordMatches(account, `${chosen} `), true)
})

test('SUPERADMIN_PASSWORD del entorno también abre la cuenta maestra (smoke/deploy)', () => {
  const chosen = 'clave-propia-del-maestro'
  const account = { email: MASTER_EMAIL, passwordHash: hashPasswordSha256(chosen) }
  assert.equal(accountPasswordMatches(account, process.env.SUPERADMIN_PASSWORD), true)
  assert.equal(accountPasswordMatches(account, 'clave-incorrecta'), false)
})

test('sin hash propio, la clave de entorno abre el primer acceso del maestro', () => {
  const account = { email: MASTER_EMAIL, passwordHash: '' }
  assert.equal(accountPasswordMatches(account, process.env.SUPERADMIN_PASSWORD), true)
  assert.equal(accountPasswordMatches(account, 'clave-incorrecta'), false)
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

test('una clave ya guardada no se reemplaza por la del servidor', () => {
  const chosen = hashPasswordSha256('clave-elegida-por-la-cuenta')
  const seeded = hashPasswordSha256(process.env.SUPERADMIN_PASSWORD)
  assert.equal(keepChosenPasswordHash(chosen, seeded), chosen)
  assert.equal(keepChosenPasswordHash('', seeded), seeded)
  assert.equal(keepChosenPasswordHash(undefined, seeded), seeded)
})

test('tokens fabricados en el cliente se rechazan', () => {
  assert.equal(isFabricatedMasterToken('superadmin-local-123'), true)
  assert.equal(isFabricatedMasterToken('superadmin-master'), true)
  assert.equal(isFabricatedMasterToken('eyJhbGciOiJIUzI1NiJ9.payload.sig'), false)
})
