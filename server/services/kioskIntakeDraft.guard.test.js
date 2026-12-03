import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

test('saveKioskIntake siembra valuationDraft en el mismo push', () => {
  const src = readFileSync(join(root, 'server/services/kiosk.service.js'), 'utf8')
  assert.match(src, /tabletAnswersToAnamnesis/)
  assert.match(src, /valuationDraft/)
  assert.match(src, /drafts:\s*\[/)
  assert.match(src, /buildKioskIntakeSignature/)
})

test('applyKioskSignature INTAKE guarda valuationDraft', () => {
  const src = readFileSync(join(root, 'src/services/kioskSignatureApply.ts'), 'utf8')
  assert.match(src, /savePatientValuationDraft/)
  assert.match(src, /tabletAnswersToAnamnesis/)
  assert.match(src, /kiosk_intake/)
})
