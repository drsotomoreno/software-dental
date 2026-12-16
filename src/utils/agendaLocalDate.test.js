import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  formatYmdEs,
  isValidYmd,
  localCalendarDateYmd,
  resolveAppointmentFormDate,
  UTC_YMD_ANTIPATTERN,
} from './agendaLocalDate.ts'

describe('agendaLocalDate', () => {
  it('localCalendarDateYmd usa componentes locales', () => {
    assert.equal(localCalendarDateYmd(new Date(2026, 11, 15, 8, 0, 0)), '2026-12-15')
    assert.equal(isValidYmd('2026-12-17'), true)
    assert.equal(isValidYmd('17/12/2026'), false)
  })

  it('resolveAppointmentFormDate no usa UTC', () => {
    assert.equal(
      resolveAppointmentFormDate({ selectionDate: '2026-12-19', agendaDate: '2026-12-16' }),
      '2026-12-19',
    )
    assert.equal(
      resolveAppointmentFormDate({
        selectionDate: null,
        agendaDate: null,
        now: new Date(2026, 11, 16, 22, 0, 0),
      }),
      '2026-12-16',
    )
    assert.match(String(UTC_YMD_ANTIPATTERN), /toISOString/)
    assert.match(formatYmdEs('2026-12-19'), /2026/)
  })
})
