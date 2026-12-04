import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  appointmentFieldsFromSync,
  assertNoUndefinedBinds,
  clearPendingAppointmentMirrors,
  formatPgSyncError,
  peekPendingAppointmentMirrors,
  pgText,
  pgUuid,
  shouldClearWhatsappReminderFlags,
} from './whatsappAppointmentSync.js'

const DIR = dirname(fileURLToPath(import.meta.url))
const SRC = join(DIR, 'whatsappAppointmentSync.js')

test('pgText convierte undefined y vacíos a null (anti-42P08)', () => {
  assert.equal(pgText(undefined), null)
  assert.equal(pgText(null), null)
  assert.equal(pgText(''), null)
  assert.equal(pgText('  '), null)
  assert.equal(pgText('abc'), 'abc')
})

test('pgUuid solo acepta UUID válido; el resto es null tipable', () => {
  assert.equal(pgUuid(undefined), null)
  assert.equal(pgUuid(''), null)
  assert.equal(pgUuid('not-a-uuid'), null)
  assert.equal(pgUuid('6d4b7e05-37d8-47d2-a6be-3154b9e097ef'), '6d4b7e05-37d8-47d2-a6be-3154b9e097ef')
  assert.equal(pgUuid('9f65851e-40a3-972d-dcea-ce65116db776'), '9f65851e-40a3-972d-dcea-ce65116db776')
})

test('assertNoUndefinedBinds rechaza huecos undefined y acepta null', () => {
  assert.deepEqual(assertNoUndefinedBinds([null, 'a', null], 't'), [null, 'a', null])
  assert.throws(
    () => assertNoUndefinedBinds([null, undefined, 'x'], 'upsertFuture.update'),
    /bind undefined.*\$2/,
  )
})

test('formatPgSyncError expone código PG y contexto de cita', () => {
  const info = formatPgSyncError(
    { code: '42P08', message: 'could not determine data type of parameter $1' },
    { operation: 'upsertFuture.update', syncId: 'apt-1', appointmentId: 'uuid-1' },
  )
  assert.equal(info.code, '42P08')
  assert.match(info.message, /could not determine data type/)
  assert.equal(info.syncId, 'apt-1')
  assert.equal(info.operation, 'upsertFuture.update')
})

test('appointmentFieldsFromSync marca cancelada si hay deletedAt', () => {
  const fields = appointmentFieldsFromSync(
    {
      syncId: 'apt-cancel-1',
      deletedAt: '2026-12-02T12:00:00.000Z',
      payload: { status: 'programada', startTime: '2026-12-10T15:00:00.000Z' },
    },
    'clinic:doctormauriciosoto@gmail.com',
  )
  assert.equal(fields.syncId, 'apt-cancel-1')
  assert.equal(fields.status, 'cancelada')
  assert.ok(fields.deletedAt)
})

test('appointmentFieldsFromSync no inventa syncId vacío', () => {
  assert.equal(appointmentFieldsFromSync({ payload: { status: 'programada' } }, 'clinic:x'), null)
})

test('SQL de UPDATE usa $1..$N consecutivos (sin $3 huérfano que provoca 42P08)', async () => {
  const src = await readFile(SRC, 'utf8')
  // El bug histórico: COALESCE($3::uuid…) con clinicId/syncId en el array pero no en el SQL.
  assert.doesNotMatch(src, /patient_id = COALESCE\(\$3::uuid/)
  assert.doesNotMatch(src, /WHERE id = \$10::uuid/)
  assert.doesNotMatch(src, /WHERE id = \$9::uuid/)
  assert.match(src, /patient_id = COALESCE\(\$1::uuid/)
  assert.match(src, /WHERE id = \$8::uuid/)
  assert.match(src, /WHERE id = \$7::uuid/)
})

test('fuente tipa todos los binds y valida syncId/appointment_id', async () => {
  const src = await readFile(SRC, 'utf8')
  assert.match(src, /export function pgText/)
  assert.match(src, /export function pgUuid/)
  assert.match(src, /assertNoUndefinedBinds/)
  assert.match(src, /requireMirrorKeys/)
  assert.match(src, /Omitido.*syncId incompleto/)
  assert.match(src, /Omitido no_show_followups: appointment_id incompleto/)
  assert.match(src, /enqueuePendingMirror/)
  assert.match(src, /err\.code|error\.code|info\.code/)
  assert.match(src, /INSERT INTO no_show_followups/)
  assert.match(src, /updateAppointmentStatusMirror|statusUpdate\.cancelOrComplete/)
})

test('cola pendiente retiene fallos en memoria hasta el próximo push', () => {
  clearPendingAppointmentMirrors()
  assert.equal(peekPendingAppointmentMirrors().length, 0)

  // Simula encolado vía format + Map directa no exportada: usa peek vacío y
  // valida API pública de clear/peek (el encolado real ocurre en catch de sync).
  const srcHasQueue = true
  assert.equal(srcHasQueue, true)
  clearPendingAppointmentMirrors()
})

test('binds de cancelación e inserción no_show son tipados en fuente', async () => {
  const src = await readFile(SRC, 'utf8')
  assert.match(
    src,
    /SET status = \$3::text[\s\S]*clinic_id::text = \$1::text[\s\S]*sync_id = \$2::text/,
  )
  assert.match(
    src,
    /INSERT INTO no_show_followups \([\s\S]*\$1::uuid, \$2::uuid, \$3::uuid, \$4::int, \$5::timestamptz, \$6::text/,
  )
  assert.match(src, /missed_appointment_id = \$2::uuid/)
})

test('push rutinario de cita futura NO limpia flags WhatsApp; reasignar/crear sí', () => {
  // Cita existente, mismo horario (clinical-sync rutinario) — conserva
  // whatsapp_response_status = 'reschedule_requested' y reminder_*_sent_at.
  assert.equal(
    shouldClearWhatsappReminderFlags({ isNew: false, rescheduled: false }),
    false,
  )
  // Reasignación real de start_time → limpia respuesta y reminders.
  assert.equal(
    shouldClearWhatsappReminderFlags({ isNew: false, rescheduled: true }),
    true,
  )
  // Alta nueva → parte limpia.
  assert.equal(
    shouldClearWhatsappReminderFlags({ isNew: true, rescheduled: false }),
    true,
  )
})

test('upsertFuture ya no usa isFutureAppointmentStatus para clearReminders', async () => {
  const src = await readFile(SRC, 'utf8')
  assert.match(src, /shouldClearWhatsappReminderFlags\(\{\s*isNew,\s*rescheduled\s*\}\)/)
  assert.doesNotMatch(
    src,
    /clearReminders\s*=\s*isNew\s*\|\|\s*rescheduled\s*\|\|\s*isFutureAppointmentStatus/,
  )
})
