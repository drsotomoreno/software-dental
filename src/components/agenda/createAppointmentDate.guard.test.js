/**
 * Guard: modal de cita usa día de agenda (no UTC) y avisa si la fecha ≠ hoy.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const modalSrc = readFileSync(join(here, 'CreateAppointmentModal.tsx'), 'utf8')
const schedulerSrc = readFileSync(join(here, 'AgendaScheduler.tsx'), 'utf8')
const storageSrc = readFileSync(join(here, '../../utils/agendaStorage.ts'), 'utf8')
const clipboardSrc = readFileSync(join(here, '../../utils/agendaClipboard.ts'), 'utf8')
const schedulerHooks = readFileSync(join(here, '../../hooks/useAppointments.ts'), 'utf8')

describe('CreateAppointmentModal fecha por defecto', () => {
  it('expone agendaDate y prioriza selection → agendaDate → hoy local', () => {
    assert.match(modalSrc, /agendaDate\?:/)
    assert.match(modalSrc, /resolveAppointmentFormDate|localCalendarDateYmd/)
    assert.match(modalSrc, /selection\?\.date/)
    assert.match(modalSrc, /agendaDate/)
    assert.doesNotMatch(
      modalSrc,
      /setAppointmentDate\(selection\?\.date \?\? new Date\(\)\.toISOString\(\)\.slice\(0,\s*10\)\)/,
    )
  })

  it('muestra aviso visible si la fecha elegida ≠ hoy (alta nueva)', () => {
    assert.match(modalSrc, /dateDiffersFromToday/)
    assert.match(modalSrc, /role="status"/)
    assert.match(modalSrc, /no en\s*\n?\s*hoy|no en hoy/)
  })

  it('AgendaScheduler pasa currentDate como agendaDate', () => {
    assert.match(schedulerSrc, /agendaDate=\{currentDate\}/)
  })
})

describe('tombstoneAppointment no es borrado en lote desde UI', () => {
  it('eliminarCita exige confirmación por cita', () => {
    assert.match(storageSrc, /window\.confirm/)
    assert.match(storageSrc, /Eliminar esta cita|eliminar esta cita/i)
  })

  it('no hay bucle/Promise.all de tombstone en agenda UI', () => {
    assert.equal(schedulerSrc.includes('tombstoneAppointment'), false)
    assert.equal(/Promise\.all\([^)]*eliminarCita/.test(schedulerSrc), false)
    assert.equal(/for\s*\([^)]+of[^)]+\)\s*\{[^}]*eliminarCita/.test(schedulerSrc), false)
    assert.equal(
      /appointments\.(map|forEach|filter)\(\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{?[^}]*eliminarCita/.test(
        schedulerSrc,
      ),
      false,
    )
    // Una sola llamada por handler (confirmación individual).
    const deleteHandler = schedulerSrc.match(
      /handleDeleteAppointment[\s\S]{0,400}?eliminarCita\([^)]+\)/,
    )
    assert.ok(deleteHandler, 'handleDeleteAppointment debe llamar eliminarCita una vez')
    assert.equal((schedulerSrc.match(/eliminarCita\(/g) || []).length, 1)
    assert.doesNotMatch(schedulerHooks, /for\s*\([\s\S]{0,80}tombstoneAppointment/)
  })

  it('clipboard solo tumba tras cortar+pegar (una fuente por iteración), no bulk delete de día', () => {
    assert.match(clipboardSrc, /for \(const (appointment|source) of cutSources\)/)
    assert.doesNotMatch(clipboardSrc, /bulkDelete/)
    assert.doesNotMatch(clipboardSrc, /eliminar todas|borrar día|clearDay/i)
  })
})
