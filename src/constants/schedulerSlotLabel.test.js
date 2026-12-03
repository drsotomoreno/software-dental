import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  formatSchedulerSlotLabel,
  generateTimeSlots,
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
