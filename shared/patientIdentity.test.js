import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  draftAliasKeys,
  linkPatientSyncIdentity,
  normalizeBirthDate,
  pickNewestConsistentDraft,
  shouldAdoptIncomingValuation,
  shouldRefuseKioskGhost,
  splitFullName,
} from './patientIdentity.js'

const KIOSK = 'kiosk-746f4c50-cf68-4053-80f4-6b3b504fda98'
const CANON = '0dc2dea9-026f-406e-ab28-e27a4d2054db'

test('nombre completo en un solo campo no duplica apellidos', () => {
  const split = splitFullName('Maria Alejandra Gasca Romero', 'Maria Alejandra Gasca Romero')
  assert.equal(split.firstName, 'Maria Alejandra')
  assert.equal(split.lastName, 'Gasca Romero')
})

test('apellidos repetidos al final del nombre se recortan', () => {
  const split = splitFullName('Maria Alejandra Gasca Romero', 'Gasca Romero')
  assert.equal(split.firstName, 'Maria Alejandra')
  assert.equal(split.lastName, 'Gasca Romero')
})

test('fecha de nacimiento de la tableta queda en YYYY-MM-DD', () => {
  assert.equal(normalizeBirthDate('1998-08-19'), '1998-08-19')
  assert.equal(normalizeBirthDate('1998-08-19T21:57:39.734Z'), '1998-08-19')
  assert.equal(normalizeBirthDate(''), '')
  assert.equal(normalizeBirthDate('1998-02-31'), '')
})

test('un kiosk sin cédula real no crea paciente fantasma SYNC-kiosk', () => {
  assert.equal(shouldRefuseKioskGhost(KIOSK, ''), true)
  assert.equal(shouldRefuseKioskGhost(KIOSK, `SYNC-${KIOSK}`), true)
  assert.equal(shouldRefuseKioskGhost(KIOSK, '1232890165'), false)
  assert.equal(shouldRefuseKioskGhost(CANON, ''), false)
})

test('el UUID canónico se conserva y el kiosco queda como alias', () => {
  const linked = linkPatientSyncIdentity(CANON, KIOSK, '')
  assert.equal(linked.syncId, CANON)
  assert.equal(linked.kioskOriginId, KIOSK)
  const promoted = linkPatientSyncIdentity(KIOSK, CANON, '')
  assert.equal(promoted.syncId, CANON)
  assert.equal(promoted.kioskOriginId, KIOSK)
})

test('las llaves de borrador incluyen ficha, kiosco y cédula', () => {
  const keys = draftAliasKeys({
    clinicalRecordId: CANON,
    patientSyncId: CANON,
    kioskOriginId: KIOSK,
    documentNumber: '1232890165',
  })
  assert.ok(keys.includes(CANON))
  assert.ok(keys.includes(KIOSK))
  assert.ok(keys.includes('1232890165'))
})

test('tras refrescar gana el valuationDraft con contenido, no el cascarón más nuevo', () => {
  const shell = {
    patientId: CANON,
    clinicalRevision: 941,
    updatedAt: '2026-12-01T22:40:00.000Z',
    valuationDraft: { anamnesis: { chiefComplaint: '' } },
  }
  const valued = {
    patientId: KIOSK,
    clinicalRevision: 3,
    updatedAt: '2026-12-01T22:08:00.000Z',
    valuationDraft: {
      anamnesis: { chiefComplaint: 'valoración' },
      treatmentPlan: [{ procedure: 'Carilla estética directa en resina' }],
    },
  }
  const picked = pickNewestConsistentDraft([shell, valued])
  assert.equal(picked.patientId, KIOSK)
  assert.equal(picked.valuationDraft.anamnesis.chiefComplaint, 'valoración')
})

test('el kiosco parte el nombre y persiste la fecha; el EMR no fabrica SYNC-kiosk', async () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const controller = await readFile(join(root, 'server/controllers/kiosk.controller.js'), 'utf8')
  const service = await readFile(join(root, 'server/services/kiosk.service.js'), 'utf8')
  const store = await readFile(join(root, 'server/services/emrV2Store.js'), 'utf8')
  assert.match(controller, /splitFullName/)
  assert.match(controller, /normalizeBirthDate/)
  assert.match(service, /birthDate/)
  assert.match(service, /kioskOriginId/)
  assert.match(store, /KIOSK_UNLINKED/)
  assert.match(store, /shouldRefuseKioskGhost/)
  assert.match(store, /datos_demograficos->>'kioskOriginId'/)
})

test('la ficha rehidrata valuationDraft por alias y no descarta el pintado parcial', async () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const draft = await readFile(join(root, 'src/utils/patientClinicalDraft.ts'), 'utf8')
  const form = await readFile(join(root, 'src/components/clinical/RapidValuationForm.tsx'), 'utf8')
  const page = await readFile(join(root, 'src/pages/PatientDetailPage.tsx'), 'utf8')
  const autosave = await readFile(join(root, 'src/hooks/useClinicalAutoSave.ts'), 'utf8')
  assert.match(draft, /kioskOriginId/)
  assert.match(draft, /pickNewestConsistentDraft/)
  assert.match(draft, /shouldPersistClinicalDraft/)
  assert.match(form, /shouldAdoptIncomingValuation/)
  assert.match(page, /shouldAdoptIncomingValuation/)
  assert.match(autosave, /beforeunload/)
  assert.match(autosave, /pendientes de confirmar en el servidor/)
})

test('un primer pintado parcial adopta la valoración más completa si nadie editó', () => {
  const painted = { anamnesis: { chiefComplaint: '' }, valuationConsent: { consentimientoValoracionAceptado: true } }
  const incoming = {
    anamnesis: { chiefComplaint: 'valoración' },
    treatmentPlan: [{ procedure: 'Carilla estética directa en resina' }],
    clinicalRevision: 941,
  }
  assert.equal(shouldAdoptIncomingValuation(painted, incoming, false), true)
  assert.equal(shouldAdoptIncomingValuation(painted, incoming, true), false)
})
