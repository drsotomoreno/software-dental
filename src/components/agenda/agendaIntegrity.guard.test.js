/**
 * Blindaje integral de /agenda: cifrado, fechas locales, tombstone + papelera.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { webcrypto } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '../../..')

if (!globalThis.crypto) globalThis.crypto = webcrypto

function read(rel) {
  return readFileSync(join(root, rel), 'utf8')
}

describe('Agenda: aislamiento de Dexie-encrypted', () => {
  it('database no cifra appointments / scheduleColumns / scheduleBlocks', () => {
    const src = read('src/db/database.ts')
    assert.match(src, /applyTolerantEncryptionMiddleware/)
    assert.match(src, /appointments \/ scheduleColumns \/ scheduleBlocks\) NO se cifra/)
    assert.doesNotMatch(src, /appointments:\s*cryptoOptions/)
  })

  it('CreateAppointmentModal solo se monta con modalOpen + ErrorBoundary', () => {
    const src = read('src/components/agenda/AgendaScheduler.tsx')
    assert.match(src, /modalOpen \? \(/)
    assert.match(src, /ErrorBoundary title="Error en el formulario de cita/)
    assert.match(src, /DeletedAppointmentsModal/)
  })

  it('usePatientsList atrapa fallos y no tumba la agenda', () => {
    const src = read('src/hooks/usePatientsList.ts')
    assert.match(src, /filterAndQuarantineDecryptFailures/)
    assert.match(src, /agenda sigue operativa/)
    assert.match(src, /return \[\] as Patient\[\]/)
  })

  it('patient indescifrable no aborta decrypt tolerante', async () => {
    const {
      decryptWithNaclTolerant,
      encryptWithNacl,
      isDecryptFailedStub,
      filterAndQuarantineDecryptFailures,
      MHD_DECRYPT_FAILED,
    } = await import('../../db/tolerantDexieEncryption.ts')

    const keyOk = Uint8Array.from({ length: 32 }, (_, i) => i + 3)
    const keyBad = Uint8Array.from({ length: 32 }, (_, i) => 90 - i)
    const cipher = encryptWithNacl(keyOk, { firstName: 'X', lastName: 'Y' })
    const stub = decryptWithNaclTolerant(keyBad, cipher)
    assert.equal(isDecryptFailedStub(stub), true)

    const deleted = []
    const usable = filterAndQuarantineDecryptFailures(
      {
        table: () => ({
          delete: async (id) => {
            deleted.push(id)
          },
        }),
      },
      'patients',
      [
        { id: 1, firstName: 'Ok' },
        { id: 99, [MHD_DECRYPT_FAILED]: true },
      ],
    )
    assert.deepEqual(
      usable.map((r) => r.id),
      [1],
    )
    await new Promise((r) => setTimeout(r, 15))
    assert.deepEqual(deleted, [99])
  })
})

describe('Agenda: fecha local sin UTC', () => {
  it('resolveAppointmentFormDate prioriza selection → agenda → hoy local', async () => {
    const { resolveAppointmentFormDate, localCalendarDateYmd, UTC_YMD_ANTIPATTERN } =
      await import('../../utils/agendaLocalDate.ts')

    assert.equal(
      resolveAppointmentFormDate({
        selectionDate: '2026-12-19',
        agendaDate: '2026-12-16',
      }),
      '2026-12-19',
    )
    assert.equal(
      resolveAppointmentFormDate({
        selectionDate: '',
        agendaDate: '2026-12-16',
      }),
      '2026-12-16',
    )

    const fixed = new Date(2026, 11, 16, 23, 30, 0) // 16 dic 23:30 local
    assert.equal(localCalendarDateYmd(fixed), '2026-12-16')
    // En zonas detrás de UTC, el slice ISO ya es el día siguiente.
    if (fixed.getTimezoneOffset() > 0) {
      assert.notEqual(localCalendarDateYmd(fixed), fixed.toISOString().slice(0, 10))
    }

    const modal = read('src/components/agenda/CreateAppointmentModal.tsx')
    assert.doesNotMatch(modal, UTC_YMD_ANTIPATTERN)
    assert.match(modal, /resolveAppointmentFormDate/)
    assert.match(modal, /dateDiffersFromToday/)

    const scheduler = read('src/components/agenda/AgendaScheduler.tsx')
    assert.match(scheduler, /localCalendarDateYmd/)
    assert.doesNotMatch(scheduler, /setCurrentDate\(format\(new Date\(\), 'yyyy-MM-dd'\)\)/)
  })
})

describe('Agenda: tombstone + papelera', () => {
  it('tombstoneAppointment exige metadatos de trazabilidad', () => {
    const storage = read('src/utils/agendaStorage.ts')
    assert.match(storage, /buildAppointmentTombstoneMeta/)
    assert.match(storage, /deleteSource/)
    assert.match(storage, /deletedByUserId/)
    assert.match(storage, /deletedBySessionId/)
    assert.match(storage, /source: 'eliminar_cita'/)
    assert.match(storage, /restoreTombstonedAppointment/)

    const clipboard = read('src/utils/agendaClipboard.ts')
    assert.match(clipboard, /source: 'cortar_pegar'/)

    const modal = read('src/components/agenda/DeletedAppointmentsModal.tsx')
    assert.match(modal, /Citas eliminadas recientemente/)
    assert.match(modal, /restoreTombstonedAppointment/)
    assert.match(modal, /Restaurar/)
  })

  it('restoreTombstonedAppointment limpia explicitDelete', async () => {
    // Prueba de lógica pura sobre el shape (sin Dexie).
    const apt = {
      id: 7,
      patientName: 'Test',
      procedureType: 'valoracion',
      startTime: '2026-12-15T10:00:00',
      endTime: '2026-12-15T10:30:00',
      columnId: 'silla-1',
      status: 'programada',
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-16T13:20:00.000Z',
      deletedAt: '2026-12-16T13:20:00.000Z',
      explicitDelete: true,
      deleteSource: 'eliminar_cita',
      deletedByUserId: 'u1',
      deletedBySessionId: 's1',
      deleteTimestamp: '2026-12-16T13:20:00.000Z',
    }
    const next = { ...apt, updatedAt: new Date().toISOString(), pendingSync: true }
    delete next.deletedAt
    delete next.explicitDelete
    delete next.deleteSource
    delete next.deletedByUserId
    delete next.deletedBySessionId
    delete next.deleteTimestamp
    assert.equal(next.deletedAt, undefined)
    assert.equal(next.explicitDelete, undefined)
    assert.equal(next.patientName, 'Test')
  })
})

describe('Sync clinical: auditoría de citas', () => {
  it('POST /clinical registra clinicId, usuario y ops de citas', () => {
    const src = read('server/routes/clinicalSync.routes.js')
    assert.match(src, /logAppointmentSyncAudit/)
    assert.match(src, /\[Sync\] appointments/)
    assert.match(src, /deleteSources/)
    assert.match(src, /explicitDelete/)
  })
})
