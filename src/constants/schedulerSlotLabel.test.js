import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  appointmentOverlapsSlot,
  formatSchedulerSlotLabel,
  generateTimeSlots,
  getAppointmentPosition,
  isLunchHourSlot,
  SCHEDULER_END_HOUR,
  SCHEDULER_START_HOUR,
} from './procedures.ts'

describe('formatSchedulerSlotLabel — reloj clínica 12 h', () => {
  test('mañana 7 a 12 con media hora', () => {
    assert.equal(formatSchedulerSlotLabel('07:00'), '7:00 a. m.')
    assert.equal(formatSchedulerSlotLabel('07:30'), '7:30 a. m.')
    assert.equal(formatSchedulerSlotLabel('12:00'), '12:00 p. m.')
    assert.equal(formatSchedulerSlotLabel('12:30'), '12:30 p. m.')
  })

  test('tarde 1 a 7 con media hora', () => {
    assert.equal(formatSchedulerSlotLabel('13:00'), '1:00 p. m.')
    assert.equal(formatSchedulerSlotLabel('14:00'), '2:00 p. m.')
    assert.equal(formatSchedulerSlotLabel('14:30'), '2:30 p. m.')
    assert.equal(formatSchedulerSlotLabel('19:00'), '7:00 p. m.')
    assert.equal(formatSchedulerSlotLabel('19:30'), '7:30 p. m.')
  })

  test('12:00 a 14:00 es almuerzo y la cita sigue ocupando la casilla', () => {
    assert.equal(isLunchHourSlot('11:30'), false)
    assert.equal(isLunchHourSlot('12:00'), true)
    assert.equal(isLunchHourSlot('13:30'), true)
    assert.equal(isLunchHourSlot('14:00'), false)

    const start = '2026-12-05T12:00:00'
    const end = '2026-12-05T12:30:00'
    assert.equal(appointmentOverlapsSlot(start, end, '2026-12-05', '12:00'), true)
    assert.equal(appointmentOverlapsSlot(start, end, '2026-12-05', '12:30'), false)
    assert.equal(
      appointmentOverlapsSlot('2026-12-05T13:00:00', '2026-12-05T14:00:00', '2026-12-05', '13:30'),
      true,
    )
    assert.equal(
      appointmentOverlapsSlot('2026-12-05T13:00:00', '2026-12-05T14:00:00', '2026-12-05', '14:00'),
      false,
    )

    const pos = getAppointmentPosition(start, end)
    const top = Number.parseFloat(pos.top)
    const height = Number.parseFloat(pos.height)
    assert.ok(top > 0 && top < 100)
    assert.ok(height > 0)
  })

  test('generateTimeSlots incluye medias horas de 7 a 19', () => {
    const slots = generateTimeSlots()
    assert.equal(SCHEDULER_START_HOUR, 7)
    assert.equal(SCHEDULER_END_HOUR, 20)
    assert.ok(slots.includes('07:00'))
    assert.ok(slots.includes('07:30'))
    assert.ok(slots.includes('13:00'))
    assert.ok(slots.includes('19:00'))
    assert.ok(slots.includes('19:30'))
    assert.ok(!slots.includes('20:00'))
  })
})
