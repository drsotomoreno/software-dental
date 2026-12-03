import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  planMissingScheduleColumnIds,
  planUnusedDefaultSeedColumnIds,
  isUnalteredFactorySeedColumn,
} from './agendaMergeRules.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

describe('healAgendaColumns — citas huérfanas tras purge', () => {
  test('planMissingScheduleColumnIds lista sillas faltantes sin mutar citas', () => {
    const missing = planMissingScheduleColumnIds(
      ['silla-1', 'silla-2'],
      ['silla-1', '0f3f2c4b-501f-4fee-9fc0-a705d382d7ba', '', null, 'silla-2'],
    )
    assert.deepEqual(missing, ['0f3f2c4b-501f-4fee-9fc0-a705d382d7ba'])
  })

  test('heal recrea silla por id y NUNCA hace appointments.update columnId', () => {
    const src = readFileSync(join(root, 'src/utils/healAgendaColumns.ts'), 'utf8')
    assert.match(src, /healOrphanAgendaColumnIds/)
    assert.match(src, /Silla recuperada/)
    assert.match(src, /scheduleColumns\.put/)
    assert.match(src, /explicitDelete/)
    assert.match(src, /sealedDeletes/)
    assert.equal(/appointments\.update/.test(src), false)
    assert.equal(/columnId:\s*fallbackColumnId/.test(src), false)
  })

  test('seed de columnas usa IDs estables (no generateId aleatorio)', () => {
    const hookSrc = readFileSync(join(root, 'src/hooks/useScheduleColumns.ts'), 'utf8')
    assert.match(hookSrc, /DEFAULT_SCHEDULE_COLUMN_IDS/)
    assert.match(hookSrc, /seedDefaultColumns/)

    const healSrc = readFileSync(join(root, 'src/utils/healAgendaColumns.ts'), 'utf8')
    assert.match(healSrc, /DEFAULT_SCHEDULE_COLUMN_IDS/)
    assert.match(healSrc, /pruneUnusedDefaultSeedColumns/)
  })

  test('pull clínico y AgendaScheduler invocan el heal', () => {
    const sync = readFileSync(join(root, 'src/services/clinicalSyncService.ts'), 'utf8')
    assert.match(sync, /healOrphanAgendaColumnIds/)

    const agenda = readFileSync(join(root, 'src/components/agenda/AgendaScheduler.tsx'), 'utf8')
    assert.match(agenda, /healOrphanAgendaColumnIds/)
    assert.match(agenda, /pruneUnusedDefaultSeedColumns/)
    assert.match(agenda, /pullSlimClinicMetadata/)
  })

  test('seed demo no inventa sillas antes del login/pull', () => {
    const dbSrc = readFileSync(join(root, 'src/db/database.ts'), 'utf8')
    assert.match(dbSrc, /No seedear sillas aquí/)
    const seedFn = readFileSync(join(root, 'src/hooks/useScheduleColumns.ts'), 'utf8')
    assert.match(seedFn, /Solo si Dexie no tiene ninguna silla/)
    // Ya no hay array de 3 defaults; solo se crea silla-1.
    assert.equal(/name:\s*'Silla 2'/.test(seedFn), false)
    assert.equal(/name:\s*'Consultorio 3'/.test(seedFn), false)
  })

  test('planUnusedDefaultSeedColumnIds: no toca Consultorio 1/2 del usuario', () => {
    // Usuario renombró silla-1 → Consultorio 1; seed fantasma intacto + Consultorio 2 propio.
    const pruned = planUnusedDefaultSeedColumnIds(
      [
        { id: 'silla-1', name: 'Consultorio 1' },
        { id: 'silla-2', name: 'Silla 2' },
        { id: 'consultorio-3', name: 'Consultorio 3' },
        { id: 'mi-consultorio-2', name: 'Consultorio 2' },
      ],
      [],
    )
    assert.deepEqual(pruned, ['silla-2', 'consultorio-3'])
    assert.equal(isUnalteredFactorySeedColumn({ id: 'silla-1', name: 'Consultorio 1' }), false)
  })

  test('planUnusedDefaultSeedColumnIds: no poda si solo hay seed de fábrica', () => {
    assert.deepEqual(
      planUnusedDefaultSeedColumnIds(
        [
          { id: 'silla-1', name: 'Silla 1' },
          { id: 'silla-2', name: 'Silla 2' },
          { id: 'consultorio-3', name: 'Consultorio 3' },
        ],
        [],
      ),
      [],
    )
  })

  test('planUnusedDefaultSeedColumnIds: conserva seed en uso por citas', () => {
    assert.deepEqual(
      planUnusedDefaultSeedColumnIds(
        [
          { id: 'silla-1', name: 'Silla 1' },
          { id: 'mi-c2', name: 'Consultorio 2' },
        ],
        ['silla-1'],
      ),
      [],
    )
  })
})
