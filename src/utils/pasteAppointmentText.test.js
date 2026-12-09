/**
 * Guard: limpieza de pegado Sheets + walk-in desde casilla.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const src = readFileSync(join(root, 'src/utils/pasteAppointmentText.ts'), 'utf8')

describe('pasteAppointmentText', () => {
  test('limpia tabulaciones y saltos a una sola línea', () => {
    assert.match(src, /replace\(\/\[\\t\\r\\n\]\+\/g,\s*' '\)/)
    assert.match(src, /replace\(\/\\s\+\/g,\s*' '\)/)
  })

  test('arma walk-in sin patientId (valoración por defecto)', () => {
    assert.match(src, /buildWalkInFromPastedText/)
    assert.match(src, /procedureType:\s*'valoracion'/)
    assert.doesNotMatch(src, /patientId:/)
  })
})
