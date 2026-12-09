/**
 * Guard: Nueva cita debe permitir walk-in (nombre manual sin patientId)
 * y no resetear el formulario cuando cambia `columns` (heal/liveQuery).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')

function readSrc(relativePath) {
  return readFileSync(join(root, relativePath), 'utf8')
}

describe('CreateAppointmentModal — walk-in / valoración sin ficha', () => {
  const modal = readSrc('src/components/agenda/CreateAppointmentModal.tsx')
  const search = readSrc('src/components/agenda/PatientSearchInput.tsx')

  test('no exige patientId para guardar', () => {
    assert.doesNotMatch(modal, /if\s*\(\s*!patientId\s*\)\s*\{[\s\S]*?setError/)
    assert.match(modal, /\.\.\.\(patientId \? \{ patientId \} : \{\}\)/)
    assert.match(modal, /isWalkInPatient/)
  })

  test('validación explícita de campos obligatorios (no HTML5 silencioso)', () => {
    assert.match(modal, /noValidate/)
    assert.match(modal, /tel[eé]fono \/ WhatsApp es obligatorio/i)
    assert.match(modal, /silla o consultorio/i)
    assert.match(modal, /fecha de la cita/i)
    assert.match(modal, /hora de inicio/i)
    assert.match(modal, /hora de fin/i)
  })

  test('hydrate del formulario no depende de columns (anti-wipe del nombre manual)', () => {
    assert.match(
      modal,
      /eslint-disable-next-line react-hooks\/exhaustive-deps -- ver comentario arriba/,
    )
    assert.match(modal, /hydratedKeyRef/)
    assert.doesNotMatch(
      modal,
      /}, \[isOpen, selection, editingAppointment, columns\]\)/,
    )
  })

  test('PatientSearchInput ofrece continuar sin ficha', () => {
    assert.match(search, /allowManualEntry/)
    assert.match(search, /Usar «\{trimmedQuery\}» sin ficha registrada/)
  })

  test('PatientSearchInput pega texto limpio sin exigir ficha', () => {
    assert.match(search, /cleanPastedAppointmentText/)
    assert.match(search, /onPaste=\{handlePaste\}/)
  })

  test('efecto de columns no resetea el formulario completo', () => {
    assert.match(modal, /Solo rellena silla vacía/)
    const columnsEffect = modal.match(
      /useEffect\(\(\) => \{\s*if \(!isOpen\) return\s*\/\/ Solo rellena silla vacía[\s\S]*?\}, \[isOpen, selection\?\.columnId, columns\]\)/,
    )
    assert.ok(columnsEffect, 'debe existir el efecto acotado de columns')
    assert.doesNotMatch(columnsEffect[0], /setPatientQuery/)
    assert.doesNotMatch(columnsEffect[0], /setPatientPhone/)
  })
})
