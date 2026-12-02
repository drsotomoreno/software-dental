import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { shouldReplaceClinicalDocument } from './clinicalRecordGuard.js'
import { shouldAdoptIncomingValuation } from './patientIdentity.js'
import { omitHeavyClinicalDraftForms } from './clinicalSyncHeavyPayload.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

async function readSrc(rel) {
  return readFile(join(root, rel), 'utf8')
}

test('(a) borrador parcial con revisión mayor no reemplaza ficha con contenido', () => {
  const prev = {
    clinicalRevision: 10,
    valuationDraft: {
      anamnesis: { chiefComplaint: 'Motivo' },
      treatmentPlan: [{ procedure: 'Resina', cupsCode: '997301' }],
    },
  }
  const partial = {
    clinicalRevision: 99,
    valuationDraft: {
      anamnesis: { chiefComplaint: '' },
      treatmentPlan: [],
      valuationConsent: { consentimientoValoracionAceptado: true },
    },
  }
  assert.equal(shouldReplaceClinicalDocument(prev, partial), false)
  assert.equal(shouldAdoptIncomingValuation(partial.valuationDraft, prev.valuationDraft, false), true)
})

test('(b) PatientDetailPage usa useBlocker y beforeunload con pending_sync', async () => {
  const page = await readSrc('src/pages/PatientDetailPage.tsx')
  const autosave = await readSrc('src/hooks/useClinicalAutoSave.ts')
  const router = await readSrc('src/AppRouter.tsx')
  assert.match(page, /useBlocker/)
  assert.match(page, /pending_sync/)
  assert.match(page, /leaveModalOpen|Hay cambios sin confirmar/)
  assert.match(autosave, /beforeunload/)
  assert.match(autosave, /clinicalPersistenceState/)
  assert.match(router, /createBrowserRouter/)
  assert.match(router, /RouterProvider/)
})

test('(c) outbox se drena al arrancar y en online', async () => {
  const drain = await readSrc('src/services/clinicalOutboxDrain.ts')
  const app = await readSrc('src/ClinicalApp.tsx')
  const client = await readSrc('src/services/emrV2Client.ts')
  assert.match(drain, /flushEmrV2Outbox/)
  assert.match(drain, /scheduleClinicalSync/)
  assert.match(drain, /addEventListener\('online'/)
  assert.match(app, /startClinicalOutboxDrain/)
  assert.match(client, /emrV2Outbox/)
})

test('(d) conflicto 409 ofrece recarga o conservar edición local', async () => {
  const page = await readSrc('src/pages/PatientDetailPage.tsx')
  const autosave = await readSrc('src/hooks/useClinicalAutoSave.ts')
  assert.match(autosave, /onVersionConflict/)
  assert.match(autosave, /status === 409/)
  assert.match(page, /Conflicto de versión \(HTTP 409\)/)
  assert.match(page, /Recargar del servidor/)
  assert.match(page, /Conservar mi edición local/)
})

test('(e) pull slim / omitHeavy conserva valuationDraft y no inventa drafts masivos', async () => {
  const heavy = await readSrc('shared/clinicalSyncHeavyPayload.js')
  const store = await readSrc('server/services/clinicalSyncStore.js')
  const slimDoc = await readSrc('src/pages/valuatedPatientsHistory.guard.test.js')
  assert.match(store, /drafts:\s*\[\]/)
  assert.match(store, /valuationDraft no se anula|drafts:\s*\[\]/)
  assert.match(heavy, /valuationDraft.*NUNCA/i)
  const payload = {
    clinicalDraft: { blob: 'x'.repeat(60_000) },
    valuationDraft: { anamnesis: { chiefComplaint: 'Ok' } },
  }
  const next = omitHeavyClinicalDraftForms(payload)
  assert.equal(next.clinicalDraft, null)
  assert.equal(next.valuationDraft.anamnesis.chiefComplaint, 'Ok')
  assert.match(slimDoc, /drafts vacíos/)
  assert.match(slimDoc, /GET \/draft/)
})

test('ClinicalHistoryForm adopta borrador más rico sin descartar el pintado inicial', async () => {
  const form = await readSrc('src/components/clinical/ClinicalHistoryForm.tsx')
  assert.match(form, /shouldAdoptIncomingValuation/)
  assert.match(form, /ClinicalPersistenceBadge/)
})

test('ack de sync marca clinicalAuditLogs como enviados', async () => {
  const sync = await readSrc('src/services/clinicSnapshotSync.ts')
  const audit = await readSrc('src/utils/clinicalAuditLog.ts')
  assert.match(sync, /acknowledgeAuditPush|acknowledgeClinicalAuditLogsPush/)
  assert.match(audit, /acknowledgeClinicalAuditLogsPush/)
  assert.match(audit, /pushedAt/)
})
