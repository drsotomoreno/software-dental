/**
 * Guard + simulación: celda de hoja de cálculo → walk-in de agenda.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const src = readFileSync(join(root, 'src/utils/pasteAppointmentText.ts'), 'utf8')
const scheduler = readFileSync(
  join(root, 'src/components/agenda/AgendaScheduler.tsx'),
  'utf8',
)

function cleanPastedAppointmentText(raw) {
  return String(raw ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function simulateSpreadsheetCellText(columns, options) {
  const line = columns.map((part) => String(part ?? '').trim()).filter(Boolean).join('\t')
  if (options?.withNewlines) return `${line}\n`
  return line
}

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

  test('simulación Sheets: una fila con columnas tab-separadas → nombre limpio', () => {
    const raw = simulateSpreadsheetCellText(['Pérez', 'Juan', '3001234567'], {
      withNewlines: true,
    })
    assert.equal(raw, 'Pérez\tJuan\t3001234567\n')
    assert.equal(cleanPastedAppointmentText(raw), 'Pérez Juan 3001234567')
  })

  test('AgendaScheduler captura Ctrl+V con textarea oculto', () => {
    assert.match(scheduler, /data-agenda-paste-capture/)
    assert.match(scheduler, /handlePasteCapture/)
    assert.match(scheduler, /pasteCaptureRef/)
  })

  test('resolvePasteTargetSlot se declara antes de handlePasteCapture (anti-TDZ)', () => {
    const resolveAt = scheduler.indexOf('const resolvePasteTargetSlot')
    const captureAt = scheduler.indexOf('const handlePasteCapture')
    assert.ok(resolveAt >= 0 && captureAt >= 0)
    assert.ok(
      resolveAt < captureAt,
      'resolvePasteTargetSlot debe ir antes de handlePasteCapture para evitar ReferenceError',
    )
  })

  test('la selección visible (✓) gana al foco de pegado anterior', () => {
    assert.match(src, /resolveAgendaPasteTarget/)
    assert.match(scheduler, /resolveAgendaPasteTarget/)
    const fnStart = src.indexOf('export function resolveAgendaPasteTarget')
    const fnBody = src.slice(fnStart, fnStart + 1200)
    const selectedBranch = fnBody.indexOf('if (keys.size > 0)')
    const fallbackFocus = fnBody.indexOf('return input.pasteFocus')
    assert.ok(selectedBranch >= 0 && fallbackFocus >= 0)
    assert.ok(selectedBranch < fallbackFocus)
  })
})
