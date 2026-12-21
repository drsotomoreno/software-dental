import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clinicaUuidFromCanonical,
  requestedClinicaId,
  sessionClinicCandidate,
  resolveAlanubeClinicContext,
} from './alanubeClinicaResolve.js'

test('la sesión de clínica usa clinica_id y el superadmin no inventa tenant', () => {
  assert.equal(sessionClinicCandidate({ clinica_id: '02a18140-75a6-46ee-ba7c-fed23b6f4d05' }), '02a18140-75a6-46ee-ba7c-fed23b6f4d05')
  assert.equal(sessionClinicCandidate({ is_superadmin: true, id: 'master' }), '')
  assert.equal(
    requestedClinicaId({ headers: { 'x-clinic-id': '02a18140-75a6-46ee-ba7c-fed23b6f4d05' } }),
    '02a18140-75a6-46ee-ba7c-fed23b6f4d05',
  )
})

test('el superadmin reutiliza la única configuración FE ya existente', async () => {
  const clinica = '02a18140-75a6-46ee-ba7c-fed23b6f4d05'
  const queries = []
  const ctx = await resolveAlanubeClinicContext(
    { user: { id: 'master-1', is_superadmin: true }, headers: {}, query: {}, body: {} },
    {
      ensureSchema: async () => {},
      listUsers: async () => [{ id: 'master-1', email: 'doctormauriciosoto@gmail.com' }],
      withPg: async (fn) =>
        fn({
          query: async (sql, params) => {
            queries.push(String(sql))
            if (String(sql).includes('FROM clinicas') && String(sql).includes('ORDER BY')) {
              return { rows: [{ id: clinica, nombre: 'Consultorio' }] }
            }
            if (String(sql).includes('FROM clinica_alanube_config') && String(sql).includes('ANY')) {
              return { rows: [] }
            }
            if (String(sql).includes('FROM clinicas') && String(sql).includes('ANY')) {
              return { rows: [] }
            }
            if (String(sql).includes('clinic_canonical_id = ANY')) {
              return { rows: [] }
            }
            if (String(sql).includes('FROM clinica_alanube_config ORDER BY')) {
              return { rows: [{ id: clinica }] }
            }
            return { rows: [] }
          },
        }),
    },
  )
  assert.equal(ctx.clinicaId, clinica)
  assert.equal(ctx.requiereSelector, false)
  assert.equal(clinicaUuidFromCanonical('clinic:demo').length, 36)
})
