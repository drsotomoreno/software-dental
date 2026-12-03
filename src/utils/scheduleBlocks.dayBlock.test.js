/**
 * Guard: «Bloquear día» debe aplicar a todas las sillas, no solo C1.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

function readSrc(relativePath) {
  return readFileSync(join(root, relativePath), 'utf8')
}

describe('Bloquear día — todas las sillas', () => {
  const modal = readSrc('src/components/agenda/BlockSlotModal.tsx')
  const scheduler = readSrc('src/components/agenda/AgendaScheduler.tsx')
  const utils = readSrc('src/utils/scheduleBlocks.ts')

  test('modal full_day inicia en todas las sillas', () => {
    assert.match(modal, /defaultType === 'full_day' \? 'all'/)
    assert.match(modal, /setBlockType\('full_day'\)[\s\S]*setColumnScope\('all'\)/)
  })

  test('openBlockDayModal no fija la primera silla del grid', () => {
    assert.match(scheduler, /columnId: ''/)
    assert.doesNotMatch(
      scheduler,
      /openBlockDayModal[\s\S]*columnId:\s*gridColumns\[0\]\?\.id/,
    )
  })

  test('isDayFullyBlocked exige cobertura de todas las sillas cuando se pasan ids', () => {
    assert.match(utils, /allColumnIds/)
    assert.match(utils, /ids\.every\(/)
  })
})
