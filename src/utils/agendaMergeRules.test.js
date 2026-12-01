/**
 * Unit tests: LWW agenda — tumbas, updates normales y empates (simetría servidor).
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  mergeShouldSkipLocal,
  remoteTombstoneStamp,
  localPendingEditStamp,
  shouldApplyRemoteAgendaUpdate,
  agendaLwwStamp,
  localTombstoneBlocksRemote,
} from './agendaMergeRules.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

describe('mergeShouldSkipLocal — tumba remota vs pendingSync', () => {
  test('(1) tumba remota más nueva vence a pendingSync local', () => {
    const local = {
      pendingSync: true,
      updatedAt: '2026-11-30T02:00:00.000Z',
    }
    const remote = {
      updatedAt: '2026-11-30T01:00:00.000Z',
      deletedAt: '2026-11-30T03:00:00.000Z',
      serverUpdatedAt: '2026-11-30T03:00:01.000Z',
    }
    assert.ok(remoteTombstoneStamp(remote) > localPendingEditStamp(local))
    assert.equal(mergeShouldSkipLocal(local, remote), false)
  })

  test('(2) edición/creación local pendingSync más nueva no es borrada por tumba remota vieja', () => {
    const local = {
      pendingSync: true,
      updatedAt: '2026-11-30T04:00:00.000Z',
    }
    const remote = {
      updatedAt: '2026-11-30T05:00:00.000Z',
      deletedAt: '2026-11-30T02:00:00.000Z',
      serverUpdatedAt: '2026-11-30T02:00:01.000Z',
    }
    assert.ok(localPendingEditStamp(local) > remoteTombstoneStamp(remote))
    assert.equal(mergeShouldSkipLocal(local, remote), true)
  })

  test('empate exacto (mismo ms): tumba remota gana — alineado a servidor stamp(next) >= stamp(prev)', () => {
    const ts = '2026-11-30T03:00:00.000Z'
    const local = { pendingSync: true, updatedAt: ts }
    const remote = { deletedAt: ts, serverUpdatedAt: ts }
    assert.equal(mergeShouldSkipLocal(local, remote), false)
  })

  test('sin tumba remota: pendingSync siempre se salta (protege edit local)', () => {
    const local = { pendingSync: true, updatedAt: '2026-11-30T02:00:00.000Z' }
    const remote = { updatedAt: '2026-11-30T09:00:00.000Z', deletedAt: null }
    assert.equal(mergeShouldSkipLocal(local, remote), true)
  })
})

describe('shouldApplyRemoteAgendaUpdate — updates normales (simetría servidor)', () => {
  test('empate de updatedAt: remoto gana (>=), igual que clinicalSyncStore', () => {
    const ts = '2026-11-30T12:00:00.000Z'
    assert.equal(
      shouldApplyRemoteAgendaUpdate({ updatedAt: ts }, { updatedAt: ts }),
      true,
    )
    assert.equal(agendaLwwStamp({ updatedAt: ts }), agendaLwwStamp({ updatedAt: ts }))
  })

  test('remoto más nuevo gana; local más nuevo no se sobrescribe', () => {
    assert.equal(
      shouldApplyRemoteAgendaUpdate(
        { updatedAt: '2026-11-30T13:00:00.000Z' },
        { updatedAt: '2026-11-30T12:00:00.000Z' },
      ),
      true,
    )
    assert.equal(
      shouldApplyRemoteAgendaUpdate(
        { updatedAt: '2026-11-30T11:00:00.000Z' },
        { updatedAt: '2026-11-30T12:00:00.000Z' },
      ),
      false,
    )
  })

  test('agendaLwwStamp ignora serverUpdatedAt (como el servidor)', () => {
    const stamp = agendaLwwStamp({
      updatedAt: '2026-11-30T10:00:00.000Z',
      serverUpdatedAt: '2099-11-30T99:00:00.000Z',
    })
    assert.equal(stamp, Date.parse('2026-11-30T10:00:00.000Z'))
  })

  test('empate tumba local vs remoto vivo: no bloquea (deja LWW remoto >=)', () => {
    const ts = '2026-11-30T08:00:00.000Z'
    assert.equal(
      localTombstoneBlocksRemote({ deletedAt: ts, updatedAt: ts }, { updatedAt: ts, deletedAt: null }),
      false,
    )
  })
})

describe('pendingSync al aceptar tumba remota (contrato applyPayload)', () => {
  test('mergeShouldSkipLocal false implica que el merge aplicará remoto y debe limpiar pending', () => {
    // Contrato documentado: applyPayload + next.pendingSync=false en mergeAppointments.
    // Aquí validamos la puerta de entrada: tumba >= local → no skip.
    const local = { pendingSync: true, updatedAt: '2026-11-30T01:00:00.000Z' }
    const remote = {
      deletedAt: '2026-11-30T01:00:00.000Z',
      serverUpdatedAt: '2026-11-30T01:00:00.000Z',
    }
    assert.equal(mergeShouldSkipLocal(local, remote), false)

    const sync = readFileSync(join(root, 'src/services/clinicalSyncService.ts'), 'utf8')
    // applyPayload fija pendingSync:false; merge refuerza tras preserve.
    assert.match(sync, /pendingSync:\s*false/)
    assert.match(sync, /next\.pendingSync = false/)
    assert.match(sync, /shouldApplyRemoteAgendaUpdate/)
  })
})
