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
  isLegacyEntityAck,
  planMissingScheduleColumnIds,
  preferLocalChairNameOnStampTie,
} from './agendaMergeRules.ts'
import {
  deliverAgendaRecord,
  isExplicitAgendaDelete,
  mergeAgendaServerRecord,
  mergeScheduleColumnServerRecord,
  shouldAckScheduleColumn,
} from '../../shared/agendaAppointmentMerge.js'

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

describe('agenda no se pierde en silencio', () => {
  test('push solo-agenda (0 pacientes) no marca citas como guardadas', () => {
    assert.equal(
      isLegacyEntityAck({ sent: 0, acceptedCount: 0, acceptedIdCount: 0, rejected: 0 }),
      false,
    )
    assert.equal(
      isLegacyEntityAck({ sent: 3, acceptedCount: 3, acceptedIdCount: 0, rejected: 0 }),
      true,
    )
    assert.equal(
      isLegacyEntityAck({ sent: 3, acceptedCount: 3, acceptedIdCount: 3, rejected: 0 }),
      false,
    )
  })

  test('silla borrada no cuenta como presente: la cita obliga a recrearla', () => {
    const missing = planMissingScheduleColumnIds(['silla-1'], ['silla-borrada'])
    assert.deepEqual(missing, ['silla-borrada'])
  })

  test('deletedAt sin explicitDelete no tumba la cita en el servidor ni en el pull', () => {
    const live = {
      syncId: 'cita-1',
      updatedAt: '2026-12-01T15:00:00.000Z',
      deletedAt: null,
      payload: { patientName: 'Elber', startTime: '2026-12-01T17:30:00', explicitDelete: false },
    }
    const bogus = {
      syncId: 'cita-1',
      updatedAt: '2026-12-01T18:00:00.000Z',
      deletedAt: '2026-12-01T18:00:00.000Z',
      payload: { patientName: 'Elber', startTime: '2026-12-01T17:30:00', deletedAt: '2026-12-01T18:00:00.000Z' },
    }
    assert.equal(isExplicitAgendaDelete(bogus), false)
    const kept = mergeAgendaServerRecord(live, bogus)
    assert.equal(kept.deletedAt, null)
    assert.equal(kept.payload.patientName, 'Elber')
    const delivered = deliverAgendaRecord(bogus)
    assert.equal(delivered.deletedAt, null)
  })

  test('borrado explícito sí tumba; push vivo sin explicitRestore no lo revive', () => {
    const live = {
      syncId: 'cita-2',
      updatedAt: '2026-12-01T15:00:00.000Z',
      payload: { patientName: 'Ana', startTime: '2026-12-01T09:00:00' },
    }
    const deleted = {
      syncId: 'cita-2',
      updatedAt: '2026-12-01T16:00:00.000Z',
      deletedAt: '2026-12-01T16:00:00.000Z',
      payload: { patientName: 'Ana', explicitDelete: true, deletedAt: '2026-12-01T16:00:00.000Z' },
    }
    const tomb = mergeAgendaServerRecord(live, deleted)
    assert.equal(tomb.deletedAt, '2026-12-01T16:00:00.000Z')
    assert.equal(isExplicitAgendaDelete(tomb), true)
    const accidental = mergeAgendaServerRecord(tomb, {
      ...live,
      updatedAt: '2026-12-01T17:00:00.000Z',
    })
    assert.equal(accidental.deletedAt, '2026-12-01T16:00:00.000Z')
    assert.equal(deliverAgendaRecord(tomb).deletedAt, '2026-12-01T16:00:00.000Z')
  })

  test('papelera: explicitRestore + stamp >= revive la tumba explícita', () => {
    const tomb = {
      syncId: 'cita-3',
      updatedAt: '2026-12-01T16:00:00.000Z',
      deletedAt: '2026-12-01T16:00:00.000Z',
      payload: {
        patientName: 'Luis',
        startTime: '2026-12-01T11:00:00',
        explicitDelete: true,
        deletedAt: '2026-12-01T16:00:00.000Z',
      },
    }
    const fromTrash = {
      syncId: 'cita-3',
      updatedAt: '2026-12-01T18:00:00.000Z',
      deletedAt: null,
      payload: {
        patientName: 'Luis',
        startTime: '2026-12-01T11:00:00',
        explicitRestore: true,
        deletedAt: null,
      },
      explicitRestore: true,
    }
    const revived = mergeAgendaServerRecord(tomb, fromTrash)
    assert.equal(revived.deletedAt, null)
    assert.equal(revived.payload?.explicitDelete, undefined)
    assert.equal(revived.payload?.explicitRestore, undefined)
    assert.equal(revived.payload?.patientName, 'Luis')
  })
})

describe('rename silla — ACK y empate anti «Silla 1»', () => {
  test('shouldAckScheduleColumn: existencia sin mismo nombre → no ACK', () => {
    const stored = {
      syncId: 'silla-1',
      updatedAt: '2026-12-02T10:00:00.000Z',
      payload: { name: 'Silla 1' },
    }
    const incoming = {
      syncId: 'silla-1',
      updatedAt: '2026-12-02T12:00:00.000Z',
      payload: { name: 'Consultorio 1' },
    }
    // LWW rechazó (incoming más nuevo pero simulamos stored viejo tras reject…):
    // si el store NO tiene el nombre entrante, no hay ACK.
    assert.equal(shouldAckScheduleColumn(stored, incoming), false)
  })

  test('shouldAckScheduleColumn: mismo nombre y stamp >= → ACK', () => {
    const stored = {
      syncId: 'silla-1',
      updatedAt: '2026-12-02T12:00:00.000Z',
      payload: { name: 'Consultorio 1' },
    }
    const incoming = {
      syncId: 'silla-1',
      updatedAt: '2026-12-02T12:00:00.000Z',
      payload: { name: 'Consultorio 1' },
    }
    assert.equal(shouldAckScheduleColumn(stored, incoming), true)
  })

  test('preferLocalChairNameOnStampTie: empate conserva Consultorio 1', () => {
    const ts = '2026-12-02T12:00:00.000Z'
    const local = { name: 'Consultorio 1', updatedAt: ts, id: 'silla-1' }
    const applied = { name: 'Silla 1', updatedAt: ts, id: 'silla-1' }
    const next = preferLocalChairNameOnStampTie(local, applied)
    assert.equal(next.name, 'Consultorio 1')
  })

  test('preferLocalChairNameOnStampTie: fábrica remota NO pisa rename aunque sea más nueva', () => {
    const local = {
      name: 'Consultorio 1',
      updatedAt: '2026-12-02T11:00:00.000Z',
      id: 'silla-1',
    }
    const applied = {
      name: 'Silla 1',
      updatedAt: '2026-12-02T12:00:00.000Z',
      id: 'silla-1',
    }
    assert.equal(preferLocalChairNameOnStampTie(local, applied).name, 'Consultorio 1')
  })

  test('preferLocalChairNameOnStampTie: rename remoto no-fábrica más nuevo sí gana', () => {
    const local = {
      name: 'Consultorio 1',
      updatedAt: '2026-12-02T11:00:00.000Z',
      id: 'silla-1',
    }
    const applied = {
      name: 'Consultorio Norte',
      updatedAt: '2026-12-02T12:00:00.000Z',
      id: 'silla-1',
    }
    assert.equal(preferLocalChairNameOnStampTie(local, applied).name, 'Consultorio Norte')
  })

  test('cliente no usa ACK legado de sillas por conteo', () => {
    const sync = readFileSync(join(root, 'src/services/clinicalSyncService.ts'), 'utf8')
    assert.match(sync, /const legacyColumns = false/)
    assert.match(sync, /preferLocalChairNameOnStampTie/)
    assert.match(sync, /pendingSync === true \|\| !row\.lastSyncedAt/)
  })

  test('servidor mergeScheduleColumnServerRecord no revierte Consultorio 1 a Silla 1', () => {
    const prev = {
      syncId: 'silla-1',
      updatedAt: '2026-12-02T11:00:00.000Z',
      payload: { name: 'Consultorio 1', order: 0 },
    }
    const next = {
      syncId: 'silla-1',
      updatedAt: '2026-12-02T12:00:00.000Z',
      payload: { name: 'Silla 1', order: 0 },
    }
    const merged = mergeScheduleColumnServerRecord(prev, next)
    assert.equal(merged.payload.name, 'Consultorio 1')
  })
})
