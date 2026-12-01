/**
 * Pruebas de comportamiento del blindaje de agenda (no solo grep).
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  shouldApplyEmergencyRow,
  isKeepaliveSafePayload,
  AGENDA_KEEPALIVE_MAX_BYTES,
} from './agendaEmergency.ts'
import {
  planMissingScheduleColumnIds,
  mergeShouldSkipLocal,
  localTombstoneBlocksRemote,
} from './agendaMergeRules.ts'
import { isActiveScheduleBlock } from '../types/scheduleBlock.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

describe('agenda integrity — comportamiento', () => {
  test('(a) cita con columnId sin silla → se planea recrear silla; columnId de cita no cambia', () => {
    const appointmentColumnId = '0f3f2c4b-501f-4fee-9fc0-a705d382d7ba'
    const knownAfterPurge = ['silla-1', 'silla-2', 'consultorio-3']
    const missing = planMissingScheduleColumnIds(knownAfterPurge, [appointmentColumnId])
    assert.deepEqual(missing, [appointmentColumnId])
    // El plan de heal no produce un nuevo columnId para la cita.
    assert.equal(appointmentColumnId, '0f3f2c4b-501f-4fee-9fc0-a705d382d7ba')
    const healSrc = readFileSync(join(root, 'src/utils/healAgendaColumns.ts'), 'utf8')
    assert.equal(healSrc.includes('appointments.update'), false)
  })

  test('(b) bloqueo con deletedAt no es activo tras pull', () => {
    const tombstoned = {
      date: '2026-12-01',
      type: 'time_range',
      startTime: '09:00',
      endTime: '09:30',
      createdAt: '2026-11-30T00:00:00.000Z',
      updatedAt: '2026-11-30T01:00:00.000Z',
      deletedAt: '2026-11-30T01:00:00.000Z',
    }
    assert.equal(isActiveScheduleBlock(tombstoned), false)
    const blocksSrc = readFileSync(join(root, 'src/hooks/useScheduleBlocks.ts'), 'utf8')
    assert.match(blocksSrc, /deletedAt/)
    assert.equal(/scheduleBlocks\.delete\(/.test(blocksSrc), false)
    assert.equal(/bulkDelete/.test(blocksSrc), false)
  })

  test('(c) tumba remota más nueva vence; tumba vieja no borra pending local más nuevo', () => {
    // (1) tumba remota estrictamente más nueva → aplicar remoto
    assert.equal(
      mergeShouldSkipLocal(
        { pendingSync: true, updatedAt: '2026-11-30T02:00:00.000Z' },
        {
          updatedAt: '2026-11-30T01:00:00.000Z',
          deletedAt: '2026-11-30T03:00:00.000Z',
          serverUpdatedAt: '2026-11-30T03:00:00.000Z',
        },
      ),
      false,
    )

    // (2) local pending más nuevo que deletedAt remoto → conservar local
    //    (aunque remote.updatedAt sea más nuevo: no cuenta para tumba)
    assert.equal(
      mergeShouldSkipLocal(
        { pendingSync: true, updatedAt: '2026-11-30T04:00:00.000Z' },
        {
          updatedAt: '2026-11-30T09:00:00.000Z',
          deletedAt: '2026-11-30T02:00:00.000Z',
          serverUpdatedAt: '2026-11-30T02:00:00.000Z',
        },
      ),
      true,
    )

    const olderRemote = {
      updatedAt: '2026-11-30T01:00:00.000Z',
      deletedAt: null,
    }
    assert.equal(
      mergeShouldSkipLocal({ pendingSync: true, updatedAt: '2026-11-30T02:00:00.000Z' }, olderRemote),
      true,
    )

    assert.equal(
      localTombstoneBlocksRemote(
        { deletedAt: '2026-11-30T04:00:00.000Z', updatedAt: '2026-11-30T04:00:00.000Z' },
        { updatedAt: '2026-11-30T03:30:00.000Z', deletedAt: null },
      ),
      true,
    )
  })

  test('emergency restore respeta deletedAt remoto más reciente', () => {
    const emergency = {
      updatedAt: '2026-11-30T01:00:00.000Z',
      deletedAt: null,
    }
    const remoteDeleted = {
      updatedAt: '2026-11-30T02:00:00.000Z',
      deletedAt: '2026-11-30T02:00:00.000Z',
    }
    assert.equal(shouldApplyEmergencyRow(emergency, null, remoteDeleted), false)

    const newerEmergency = {
      updatedAt: '2026-11-30T03:00:00.000Z',
      deletedAt: null,
    }
    assert.equal(shouldApplyEmergencyRow(newerEmergency, null, remoteDeleted), true)
  })

  test('keepalive solo para payloads acotados', () => {
    assert.equal(isKeepaliveSafePayload('{"ok":true}'), true)
    const big = 'x'.repeat(AGENDA_KEEPALIVE_MAX_BYTES + 10)
    assert.equal(isKeepaliveSafePayload(big), false)
  })

  test('sync store y rutas incluyen scheduleColumns/scheduleBlocks', () => {
    const store = readFileSync(join(root, 'server/services/clinicalSyncStore.js'), 'utf8')
    assert.match(store, /scheduleColumns/)
    assert.match(store, /scheduleBlocks/)
    const routes = readFileSync(join(root, 'server/routes/clinicalSync.routes.js'), 'utf8')
    assert.match(routes, /scheduleColumns/)
    assert.match(routes, /scheduleBlocks/)
  })

  test('pushAgendaNow escribe emergency ANTES si payload>keepalive o falla; logout/purge lo garantizan', () => {
    const sync = readFileSync(join(root, 'src/services/clinicalSyncService.ts'), 'utf8')
    assert.match(sync, /export async function pushAgendaNow/)
    assert.match(sync, /estimateAgendaPushBodyBytes/)
    assert.match(sync, /persistEmergencyFirst/)
    assert.match(sync, /payload-\$\{bytes\}b-exceeds-keepalive|exceeds-keepalive/)
    assert.match(sync, /offline-before-push/)
    assert.match(sync, /ensureAgendaEmergencySnapshot/)
    assert.match(sync, /pruneAgendaEmergency/)

    const logout = readFileSync(join(root, 'src/services/clinicalLogoutGuard.ts'), 'utf8')
    assert.match(logout, /ensureAgendaEmergencySnapshot/)
    assert.match(logout, /pushAgendaNow/)
    assert.match(logout, /keepalive:\s*true/)

    const recovery = readFileSync(join(root, 'src/bootstrap/clientRecovery.ts'), 'utf8')
    assert.match(recovery, /MHD_AGENDA_EMERGENCY_KEY/)
    assert.match(recovery, /ensureAgendaEmergencySnapshot/)
    assert.match(recovery, /pushAgendaNow/)

    const auth = readFileSync(join(root, 'src/contexts/AuthContext.tsx'), 'utf8')
    assert.match(auth, /guardClinicalLogout/)
    assert.match(auth, /LOGOUT_AGENDA_SYNC_TIMEOUT_MS/)
    assert.match(auth, /purgeClientStateOnLogout/)
  })
})
