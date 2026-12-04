import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MASTER_ARCHIVE_USER_IDS,
  MASTER_CANONICAL_CLINIC_ID,
  MASTER_CANONICAL_USER_ID,
  MASTER_EMAIL,
  archiveMasterDuplicateUsers,
  isArchivedSubscriptionUser,
  pickCanonicalMasterUser,
  remapSessionsToCanonicalMaster,
} from './masterAccountUnify.js'
import { tenantsFromAccounts, listTenants, resetSuperadminOverrides } from './superadminDashboard.js'

test('archiveMasterDuplicateUsers archiva duplicados y conserva el canónico', () => {
  const result = archiveMasterDuplicateUsers([
    {
      id: MASTER_CANONICAL_USER_ID,
      email: MASTER_EMAIL,
      nombre: 'Mauricio Soto',
      clinicName: 'Dr. Mauricio Soto',
      clinicId: MASTER_CANONICAL_CLINIC_ID,
      repsCode: '6800103898-01',
      rethusNumber: '79904620',
      estado_pago: 'exento',
      plan: 'exento',
    },
    {
      id: MASTER_ARCHIVE_USER_IDS[0],
      email: MASTER_EMAIL,
      nombre: 'Dr. Mauricio Soto',
      estado_pago: 'exento',
      plan: 'exento',
    },
    {
      id: MASTER_ARCHIVE_USER_IDS[1],
      email: MASTER_EMAIL,
      nombre: 'Dr. Mauricio Soto',
      estado_pago: 'exento',
      plan: 'exento',
    },
  ])

  assert.equal(result.changed, true)
  assert.deepEqual(result.archivedIds.sort(), [...MASTER_ARCHIVE_USER_IDS].sort())
  const canonical = result.users.find((user) => user.id === MASTER_CANONICAL_USER_ID)
  assert.equal(canonical.archived, undefined)
  assert.equal(canonical.clinicId, MASTER_CANONICAL_CLINIC_ID)
  assert.equal(canonical.repsCode, '6800103898-01')
  assert.equal(canonical.rethusNumber, '79904620')
  for (const id of MASTER_ARCHIVE_USER_IDS) {
    const dup = result.users.find((user) => user.id === id)
    assert.equal(dup.archived, true)
    assert.equal(dup.mergedInto, MASTER_CANONICAL_USER_ID)
  }
})

test('tenantsFromAccounts muestra una sola fila maestra y ancla clinicUuid canónico', () => {
  const users = [
    {
      id: MASTER_CANONICAL_USER_ID,
      email: MASTER_EMAIL,
      nombre: 'Mauricio Soto',
      clinicName: 'Dr. Mauricio Soto',
      clinicId: MASTER_CANONICAL_CLINIC_ID,
      repsCode: '6800103898-01',
      rethusNumber: '79904620',
      estado_pago: 'exento',
      plan: 'exento',
      rol: 'superadmin',
    },
    {
      id: MASTER_ARCHIVE_USER_IDS[0],
      email: MASTER_EMAIL,
      nombre: 'Dr. Mauricio Soto',
      estado_pago: 'exento',
      plan: 'exento',
      rol: 'superadmin',
      archived: true,
      mergedInto: MASTER_CANONICAL_USER_ID,
    },
    {
      id: MASTER_ARCHIVE_USER_IDS[1],
      email: MASTER_EMAIL,
      nombre: 'Dr. Mauricio Soto',
      estado_pago: 'exento',
      plan: 'exento',
      rol: 'superadmin',
    },
  ]

  const tenants = tenantsFromAccounts(users)
  const masters = tenants.filter((tenant) => tenant.platformOwner)
  assert.equal(masters.length, 1)
  assert.equal(masters[0].id, MASTER_CANONICAL_USER_ID)
  assert.equal(masters[0].repsCode, '6800103898-01')
  assert.equal(masters[0].rethus, '79904620')
  assert.equal(masters[0].clinicUuid, MASTER_CANONICAL_CLINIC_ID)
})

test('attachWhatsappBalances ancla Rec/Chat del maestro a la clínica canónica', async () => {
  resetSuperadminOverrides()
  const accounts = [
    {
      id: MASTER_CANONICAL_USER_ID,
      email: MASTER_EMAIL,
      nombre: 'Mauricio Soto',
      clinicName: 'Dr. Mauricio Soto',
      clinicId: MASTER_CANONICAL_CLINIC_ID,
      repsCode: '6800103898-01',
      rethusNumber: '79904620',
      estado_pago: 'exento',
      plan: 'exento',
      rol: 'superadmin',
    },
    {
      id: MASTER_ARCHIVE_USER_IDS[0],
      email: MASTER_EMAIL,
      nombre: 'Ghost',
      estado_pago: 'exento',
      plan: 'exento',
      archived: true,
      mergedInto: MASTER_CANONICAL_USER_ID,
    },
  ]

  const listed = await listTenants({
    accounts,
    query: async (sql) => {
      if (sql.includes('FROM clinicas') || sql.includes('whatsapp_contact_phone')) {
        return [
          {
            id: MASTER_CANONICAL_CLINIC_ID,
            whatsapp_contact_phone: '573187080343',
            reminders_balance: 100,
            chatbot_sessions_balance: 199,
            whatsapp_token_status: 'expired',
            whatsapp_connected: false,
          },
          {
            id: MASTER_CANONICAL_USER_ID,
            whatsapp_contact_phone: '573187080343',
            reminders_balance: 0,
            chatbot_sessions_balance: 0,
            whatsapp_token_status: null,
            whatsapp_connected: true,
          },
        ]
      }
      return []
    },
  })

  const masters = listed.tenants.filter((tenant) => tenant.platformOwner)
  assert.equal(masters.length, 1)
  assert.equal(masters[0].clinicUuid, MASTER_CANONICAL_CLINIC_ID)
  assert.equal(masters[0].whatsappContactPhone, '573187080343')
  assert.equal(masters[0].whatsappRemindersBalance, 100)
  assert.equal(masters[0].whatsappChatbotBalance, 199)
  assert.equal(masters[0].whatsappOwnTokenExpired, true)
  resetSuperadminOverrides()
})

test('remapSessionsToCanonicalMaster reasigna userId archivado', () => {
  const result = remapSessionsToCanonicalMaster(
    [
      { token: 'a', userId: MASTER_ARCHIVE_USER_IDS[0] },
      { token: 'b', userId: MASTER_CANONICAL_USER_ID },
    ],
    [MASTER_ARCHIVE_USER_IDS[0]],
  )
  assert.equal(result.changed, true)
  assert.equal(result.sessions[0].userId, MASTER_CANONICAL_USER_ID)
  assert.equal(result.sessions[1].userId, MASTER_CANONICAL_USER_ID)
})

test('pickCanonicalMasterUser ignora archived', () => {
  const picked = pickCanonicalMasterUser([
    {
      id: MASTER_ARCHIVE_USER_IDS[0],
      email: MASTER_EMAIL,
      archived: true,
      mergedInto: MASTER_CANONICAL_USER_ID,
    },
    {
      id: MASTER_CANONICAL_USER_ID,
      email: MASTER_EMAIL,
      repsCode: '6800103898-01',
    },
  ])
  assert.equal(picked.id, MASTER_CANONICAL_USER_ID)
  assert.equal(isArchivedSubscriptionUser(picked), false)
})
