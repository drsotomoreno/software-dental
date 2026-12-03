import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { planMissingScheduleColumnIds } from './agendaMergeRules.ts'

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
    const dbSrc = readFileSync(join(root, 'src/db/database.ts'), 'utf8')
    assert.match(dbSrc, /DEFAULT_SCHEDULE_COLUMN_IDS/)
    assert.match(dbSrc, /healOrphanAgendaColumnIds/)

    const hookSrc = readFileSync(join(root, 'src/hooks/useScheduleColumns.ts'), 'utf8')
    assert.match(hookSrc, /DEFAULT_SCHEDULE_COLUMN_IDS/)
  })

  test('pull clínico y AgendaScheduler invocan el heal', () => {
    const sync = readFileSync(join(root, 'src/services/clinicalSyncService.ts'), 'utf8')
    assert.match(sync, /healOrphanAgendaColumnIds/)

    const agenda = readFileSync(join(root, 'src/components/agenda/AgendaScheduler.tsx'), 'utf8')
    assert.match(agenda, /healOrphanAgendaColumnIds/)
  })
})
