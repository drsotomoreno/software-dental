/**
 * Espejo Postgres de citas para recordatorios WhatsApp.
 * Se dispara desde clinical-sync; no altera botones wa.me manuales.
 *
 * Regla anti-42P08: todo bind es null explícito (nunca undefined) y cada
 * `$N` del SQL lleva cast (`::uuid` / `::text` / …). Los índices de
 * parámetro son consecutivos desde `$1` (sin huecos).
 */
import { clinicaUuidFromCanonical } from './clinicPatientMirror.js'
import { withPgClient } from './durableStore.js'
import { ensureWhatsappClinicSchema, isClinicUuid } from './whatsappClinicStore.js'
import {
  isNoShowStatus,
  isFutureAppointmentStatus,
  noShowInitialFollowup,
} from './whatsappRemindersLogic.js'
import { normalizeMetaRecipient } from './metaWhatsappClient.js'

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Cola local de citas que fallaron al espejar; se reintenta en el próximo push. */
const pendingMirrorBySyncId = new Map()

function payloadOf(record) {
  if (!record || typeof record !== 'object') return null
  if (record.payload && typeof record.payload === 'object') return record.payload
  return record
}

/** Normaliza undefined/'' → null para binds tipados de node-pg. */
export function pgText(value) {
  if (value === undefined || value === null) return null
  const text = String(value).trim()
  return text || null
}

/**
 * Solo UUID hex válido → string; si no, null tipable con `$n::uuid`.
 * Evita 22P02 y 42P08 por valores vacíos o no-UUID.
 */
export function pgUuid(value) {
  const text = pgText(value)
  if (!text) return null
  return UUID_RE.test(text) ? text : null
}

/** Falla en tests/runtime si algún bind sigue siendo undefined (node-pg → 42P08). */
export function assertNoUndefinedBinds(params, operation) {
  const list = Array.isArray(params) ? params : []
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === undefined) {
      throw new Error(
        `[WhatsAppSync] bind undefined en ${operation || 'query'} ($${i + 1})`,
      )
    }
  }
  return list
}

export function formatPgSyncError(error, context = {}) {
  const err = error && typeof error === 'object' ? error : { message: String(error) }
  return {
    code: err.code || null,
    message: err.message || String(error),
    operation: context.operation || null,
    appointmentId: context.appointmentId || null,
    syncId: context.syncId || null,
    clinicId: context.clinicId || null,
  }
}

function logMirrorFailure(error, context = {}) {
  const info = formatPgSyncError(error, context)
  console.warn(
    '[WhatsAppSync] Cita no espejada',
    JSON.stringify(info),
  )
  return info
}

function enqueuePendingMirror(clinicCanonical, fields, errorInfo) {
  const syncId = pgText(fields?.syncId)
  if (!syncId) return
  const prev = pendingMirrorBySyncId.get(syncId)
  pendingMirrorBySyncId.set(syncId, {
    clinicCanonical: String(clinicCanonical || ''),
    fields: { ...fields },
    attempts: (prev?.attempts || 0) + 1,
    lastError: errorInfo,
    enqueuedAt: new Date().toISOString(),
  })
}

export function peekPendingAppointmentMirrors() {
  return [...pendingMirrorBySyncId.values()]
}

export function clearPendingAppointmentMirrors() {
  pendingMirrorBySyncId.clear()
}

export function appointmentFieldsFromSync(raw, clinicCanonical) {
  const payload = payloadOf(raw)
  if (!payload) return null
  const syncId = String(raw.syncId || payload.syncId || payload.id || '').trim()
  if (!syncId) return null

  const startTime = String(payload.startTime || payload.start_time || '').trim()
  const status = String(payload.status || 'programada').trim().toLowerCase()
  const patientPhone = normalizeMetaRecipient(
    payload.patientPhone || payload.patient_phone || payload.phone || '',
  )
  const patientName = String(payload.patientName || payload.patient_name || '').trim() || null
  const patientSyncId =
    String(payload.patientSyncId || payload.patientId || payload.patient_sync_id || '').trim() ||
    null
  const deletedAt = raw.deletedAt || payload.deletedAt || null

  return {
    syncId,
    clinicCanonical: String(clinicCanonical || raw.clinicId || payload.clinicId || '').trim(),
    startTime: startTime || null,
    status: deletedAt ? 'cancelada' : status,
    patientPhone: patientPhone || null,
    patientName,
    patientSyncId,
    deletedAt: deletedAt ? String(deletedAt) : null,
  }
}

/**
 * Resuelve UUID de clínica alineado al espejo de pacientes + clinic_canonical_id.
 */
export async function resolveClinicUuidFromSyncCanonical(canonical) {
  const key = String(canonical || '').trim()
  if (!key) return null
  await ensureWhatsappClinicSchema()

  const bare = key.startsWith('clinic:') ? key.slice('clinic:'.length) : key
  const canonicalId = key.startsWith('clinic:') ? key : `clinic:${bare}`
  const hashed = clinicaUuidFromCanonical(canonicalId)

  return withPgClient(async (client) => {
    const byCanonical = await client.query(
      `SELECT id FROM clinicas
        WHERE clinic_canonical_id = $1::text
           OR clinic_canonical_id = $2::text
        LIMIT 1`,
      assertNoUndefinedBinds([pgText(canonicalId), pgText(key)], 'resolveClinic.byCanonical'),
    )
    if (byCanonical.rows[0]?.id) return String(byCanonical.rows[0].id)

    if (isClinicUuid(bare)) {
      await client.query(
        `INSERT INTO clinicas (id, nombre, clinic_canonical_id)
         VALUES ($1::uuid, $2::text, $3::text)
         ON CONFLICT (id) DO UPDATE SET
           clinic_canonical_id = COALESCE(clinicas.clinic_canonical_id, EXCLUDED.clinic_canonical_id)`,
        assertNoUndefinedBinds(
          [pgUuid(bare), pgText(bare.slice(0, 255)), pgText(canonicalId)],
          'resolveClinic.insertBare',
        ),
      )
      return bare
    }

    await client.query(
      `INSERT INTO clinicas (id, nombre, clinic_canonical_id)
       VALUES ($1::uuid, $2::text, $3::text)
       ON CONFLICT (id) DO UPDATE SET
         clinic_canonical_id = COALESCE(clinicas.clinic_canonical_id, EXCLUDED.clinic_canonical_id)`,
      assertNoUndefinedBinds(
        [pgUuid(hashed), pgText(bare.slice(0, 255) || 'Clínica'), pgText(canonicalId)],
        'resolveClinic.insertHashed',
      ),
    )
    return hashed
  })
}

async function resolvePatientUuid(client, clinicId, patientSyncId) {
  const sync = pgText(patientSyncId)
  const clinic = pgText(clinicId)
  if (!sync || !clinic) return null
  const result = await client.query(
    `SELECT id FROM pacientes
      WHERE clinica_id::text = $1::text
        AND sync_id = $2::text
        AND deleted_at IS NULL
      LIMIT 1`,
    assertNoUndefinedBinds([clinic, sync], 'resolvePatientUuid'),
  )
  return pgUuid(result.rows[0]?.id)
}

function requireMirrorKeys(clinicId, fields, operation) {
  const clinic = pgUuid(clinicId) || pgText(clinicId)
  const syncId = pgText(fields?.syncId)
  if (!clinic) {
    console.warn(`[WhatsAppSync] Omitido ${operation}: clinic_id incompleto`)
    return null
  }
  if (!syncId) {
    console.warn(`[WhatsAppSync] Omitido ${operation}: syncId incompleto`)
    return null
  }
  return { clinicId: clinic, syncId }
}

/**
 * ¿Hay que anular flags WhatsApp (reminders + respuesta del paciente)?
 * Solo al crear o al cambiar de verdad el start_time — nunca en un push
 * rutinario de clinical-sync sobre la misma cita futura.
 */
export function shouldClearWhatsappReminderFlags({ isNew = false, rescheduled = false } = {}) {
  return Boolean(isNew || rescheduled)
}

/**
 * Crea/reprograma cita futura.
 * Limpia reminders / whatsapp_response_* solo si isNew || rescheduled.
 */
export async function upsertFutureAppointmentMirror(clinicId, fields) {
  await ensureWhatsappClinicSchema()
  const keys = requireMirrorKeys(clinicId, fields, 'upsertFuture')
  if (!keys) return { ok: false, skipped: true, reason: 'incomplete_keys' }

  return withPgClient(async (client) => {
    const patientId = await resolvePatientUuid(client, keys.clinicId, fields.patientSyncId)
    const patientSyncId = pgText(fields.patientSyncId)
    const patientPhone = pgText(fields.patientPhone)
    const patientName = pgText(fields.patientName)
    const startTime = pgText(fields.startTime)
    const status = pgText(fields.status) || 'programada'
    const { syncId } = keys

    const prev = await client.query(
      `SELECT id, start_time, status
         FROM appointments
        WHERE clinic_id::text = $1::text
          AND sync_id = $2::text
        LIMIT 1`,
      assertNoUndefinedBinds([String(keys.clinicId), syncId], 'upsertFuture.select'),
    )

    const previousStart = prev.rows[0]?.start_time
      ? new Date(prev.rows[0].start_time).toISOString()
      : null
    const rescheduled =
      Boolean(previousStart) &&
      startTime &&
      previousStart !== new Date(startTime).toISOString()
    const isNew = !prev.rows[0]
    const clearReminders = shouldClearWhatsappReminderFlags({ isNew, rescheduled })

    let appointmentId = pgUuid(prev.rows[0]?.id)
    if (appointmentId) {
      // Parámetros consecutivos $1..$8 (sin huecos: PG tipa cada $N).
      const updated = await client.query(
        `UPDATE appointments SET
           patient_id = COALESCE($1::uuid, patient_id),
           patient_sync_id = COALESCE($2::text, patient_sync_id),
           patient_phone = COALESCE($3::text, patient_phone),
           patient_name = COALESCE($4::text, patient_name),
           start_time = COALESCE($5::timestamptz, start_time),
           status = $6::text,
           reminder_48h_sent_at = CASE WHEN $7::boolean THEN NULL ELSE reminder_48h_sent_at END,
           reminder_24h_sent_at = CASE WHEN $7::boolean THEN NULL ELSE reminder_24h_sent_at END,
           confirmed_by_patient = CASE WHEN $7::boolean THEN FALSE ELSE confirmed_by_patient END,
           whatsapp_response_status = CASE WHEN $7::boolean THEN NULL ELSE whatsapp_response_status END,
           whatsapp_response_at = CASE WHEN $7::boolean THEN NULL ELSE whatsapp_response_at END,
           updated_at = CURRENT_TIMESTAMP
         WHERE id = $8::uuid
         RETURNING id`,
        assertNoUndefinedBinds(
          [
            patientId,
            patientSyncId,
            patientPhone,
            patientName,
            startTime,
            status,
            Boolean(clearReminders),
            appointmentId,
          ],
          'upsertFuture.update',
        ),
      )
      appointmentId = pgUuid(updated.rows[0]?.id) || appointmentId
    } else {
      const clinicUuid = pgUuid(keys.clinicId)
      if (!clinicUuid) {
        console.warn('[WhatsAppSync] Omitido upsertFuture.insert: clinic_id no es UUID')
        return { ok: false, skipped: true, reason: 'clinic_not_uuid' }
      }
      const inserted = await client.query(
        `INSERT INTO appointments (
           clinic_id, sync_id, patient_id, patient_sync_id, patient_phone, patient_name,
           start_time, status, reminder_48h_sent_at, reminder_24h_sent_at,
           confirmed_by_patient, updated_at
         ) VALUES (
           $1::uuid, $2::text, $3::uuid, $4::text, $5::text, $6::text,
           $7::timestamptz, $8::text, NULL, NULL, FALSE, CURRENT_TIMESTAMP
         )
         RETURNING id`,
        assertNoUndefinedBinds(
          [
            clinicUuid,
            syncId,
            patientId,
            patientSyncId,
            patientPhone,
            patientName,
            startTime,
            status,
          ],
          'upsertFuture.insert',
        ),
      )
      appointmentId = pgUuid(inserted.rows[0]?.id)
    }

    // Si el paciente reagenda, cierra follow-ups activos / pending_manual_call.
    if (patientSyncId || patientPhone || patientId) {
      await client.query(
        `UPDATE no_show_followups
            SET status = 'scheduled',
                updated_at = CURRENT_TIMESTAMP
          WHERE clinic_id::text = $1::text
            AND status IN ('active', 'pending_manual_call')
            AND (
              ($2::uuid IS NOT NULL AND patient_id = $2::uuid)
              OR ($3::text IS NOT NULL AND patient_id IN (
                    SELECT id FROM pacientes
                     WHERE clinica_id::text = $1::text
                       AND sync_id = $3::text
                  ))
            )`,
        assertNoUndefinedBinds(
          [String(keys.clinicId), patientId, patientSyncId],
          'upsertFuture.closeFollowups',
        ),
      )
    }

    return { ok: true, appointmentId, clearedReminders: clearReminders }
  })
}

/**
 * Cita marcada como inasistencia → follow-up step 1 a las +24h de la hora perdida.
 */
export async function markAppointmentNoShowMirror(clinicId, fields) {
  await ensureWhatsappClinicSchema()
  const keys = requireMirrorKeys(clinicId, fields, 'markNoShow')
  if (!keys) return { ok: false, skipped: true, reason: 'incomplete_keys' }

  const startTime = pgText(fields.startTime) || new Date().toISOString()
  const initial = noShowInitialFollowup(startTime)

  return withPgClient(async (client) => {
    const patientId = await resolvePatientUuid(client, keys.clinicId, fields.patientSyncId)
    const patientSyncId = pgText(fields.patientSyncId)
    const patientPhone = pgText(fields.patientPhone)
    const patientName = pgText(fields.patientName)
    const status = pgText(fields.status) || 'no_asistio'
    const { syncId } = keys

    const prev = await client.query(
      `SELECT id, patient_id FROM appointments
        WHERE clinic_id::text = $1::text AND sync_id = $2::text
        LIMIT 1`,
      assertNoUndefinedBinds([String(keys.clinicId), syncId], 'markNoShow.select'),
    )

    let appointmentId = pgUuid(prev.rows[0]?.id)
    let resolvedPatientId = pgUuid(prev.rows[0]?.patient_id) || patientId

    if (appointmentId) {
      const updated = await client.query(
        `UPDATE appointments SET
           patient_id = COALESCE($1::uuid, patient_id),
           patient_sync_id = COALESCE($2::text, patient_sync_id),
           patient_phone = COALESCE($3::text, patient_phone),
           patient_name = COALESCE($4::text, patient_name),
           start_time = COALESCE($5::timestamptz, start_time),
           status = $6::text,
           updated_at = CURRENT_TIMESTAMP
         WHERE id = $7::uuid
         RETURNING id, patient_id`,
        assertNoUndefinedBinds(
          [
            patientId,
            patientSyncId,
            patientPhone,
            patientName,
            startTime,
            status,
            appointmentId,
          ],
          'markNoShow.update',
        ),
      )
      appointmentId = pgUuid(updated.rows[0]?.id) || appointmentId
      resolvedPatientId = pgUuid(updated.rows[0]?.patient_id) || resolvedPatientId
    } else {
      const clinicUuid = pgUuid(keys.clinicId)
      if (!clinicUuid) {
        console.warn('[WhatsAppSync] Omitido markNoShow.insert: clinic_id no es UUID')
        return { ok: false, skipped: true, reason: 'clinic_not_uuid' }
      }
      const inserted = await client.query(
        `INSERT INTO appointments (
           clinic_id, sync_id, patient_id, patient_sync_id, patient_phone, patient_name,
           start_time, status, updated_at
         ) VALUES (
           $1::uuid, $2::text, $3::uuid, $4::text, $5::text, $6::text,
           $7::timestamptz, $8::text, CURRENT_TIMESTAMP
         )
         RETURNING id, patient_id`,
        assertNoUndefinedBinds(
          [
            clinicUuid,
            syncId,
            patientId,
            patientSyncId,
            patientPhone,
            patientName,
            startTime,
            status,
          ],
          'markNoShow.insert',
        ),
      )
      appointmentId = pgUuid(inserted.rows[0]?.id)
      resolvedPatientId = pgUuid(inserted.rows[0]?.patient_id) || patientId
    }

    if (!appointmentId) {
      console.warn(
        '[WhatsAppSync] Omitido no_show_followups: appointment_id incompleto',
        syncId,
      )
      return { ok: false, skipped: true, reason: 'appointment_missing', syncId }
    }

    // Evita duplicar follow-ups activos para la misma cita perdida.
    const existing = await client.query(
      `SELECT id FROM no_show_followups
        WHERE clinic_id::text = $1::text
          AND missed_appointment_id = $2::uuid
          AND status IN ('active', 'pending_manual_call', 'scheduled')
        LIMIT 1`,
      assertNoUndefinedBinds(
        [String(keys.clinicId), appointmentId],
        'markNoShow.existingFollowup',
      ),
    )
    if (existing.rows[0]) {
      const followupId = pgUuid(existing.rows[0].id)
      await client.query(
        `UPDATE no_show_followups
            SET status = 'active',
                step = 1,
                next_send_at = $3::timestamptz,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = $2::uuid
            AND clinic_id::text = $1::text`,
        assertNoUndefinedBinds(
          [String(keys.clinicId), followupId, pgText(initial.next_send_at)],
          'markNoShow.reuseFollowup',
        ),
      )
      return { ok: true, appointmentId, followupId, reused: true }
    }

    const inserted = await client.query(
      `INSERT INTO no_show_followups (
         clinic_id, patient_id, missed_appointment_id, step, next_send_at, status
       ) VALUES (
         $1::uuid, $2::uuid, $3::uuid, $4::int, $5::timestamptz, $6::text
       )
       RETURNING id`,
      assertNoUndefinedBinds(
        [
          pgUuid(keys.clinicId),
          resolvedPatientId,
          appointmentId,
          Number(initial.step) || 1,
          pgText(initial.next_send_at),
          pgText(initial.status) || 'active',
        ],
        'markNoShow.insertFollowup',
      ),
    )

    return { ok: true, appointmentId, followupId: inserted.rows[0]?.id, reused: false }
  })
}

async function updateAppointmentStatusMirror(clinicId, fields) {
  const keys = requireMirrorKeys(clinicId, fields, 'statusUpdate')
  if (!keys) return { ok: false, skipped: true, reason: 'incomplete_keys' }
  const status = pgText(fields.status) || 'cancelada'
  await ensureWhatsappClinicSchema()
  await withPgClient(async (client) => {
    await client.query(
      `UPDATE appointments
          SET status = $3::text,
              updated_at = CURRENT_TIMESTAMP
        WHERE clinic_id::text = $1::text
          AND sync_id = $2::text`,
      assertNoUndefinedBinds(
        [String(keys.clinicId), keys.syncId, status],
        'statusUpdate.cancelOrComplete',
      ),
    )
  })
  return { ok: true, syncId: keys.syncId, status }
}

/**
 * Punto de entrada desde clinical-sync push.
 * @param {string} clinicCanonical clinic:{tenantId}
 * @param {unknown[]} appointmentsRaw
 */
export async function syncAppointmentsFromClinicalPush(clinicCanonical, appointmentsRaw = []) {
  const list = Array.isArray(appointmentsRaw) ? appointmentsRaw : []

  // Reinyecta fallos previos de esta clínica para no descartarlos en silencio.
  const pendingForClinic = []
  for (const pending of pendingMirrorBySyncId.values()) {
    if (
      pending.clinicCanonical === String(clinicCanonical || '') &&
      pending.fields &&
      !list.some((raw) => {
        const f = appointmentFieldsFromSync(raw, clinicCanonical)
        return f && f.syncId === pending.fields.syncId
      })
    ) {
      pendingForClinic.push({ syncId: pending.fields.syncId, ...pending.fields })
    }
  }
  const combined = list.concat(pendingForClinic)
  if (!combined.length) return { ok: true, processed: 0, failed: 0, pending: pendingMirrorBySyncId.size }

  let clinicId
  try {
    clinicId = await resolveClinicUuidFromSyncCanonical(clinicCanonical)
  } catch (error) {
    logMirrorFailure(error, { operation: 'resolveClinic', syncId: null })
    return { ok: false, processed: 0, failed: combined.length, error: 'clinic_resolve_failed' }
  }
  if (!clinicId) return { ok: false, processed: 0, failed: combined.length, error: 'clinic_missing' }

  let processed = 0
  let failed = 0
  for (const raw of combined) {
    const fields = appointmentFieldsFromSync(raw, clinicCanonical) ||
      (raw && raw.syncId
        ? {
            syncId: String(raw.syncId),
            status: String(raw.status || 'programada'),
            startTime: raw.startTime || null,
            patientPhone: raw.patientPhone || null,
            patientName: raw.patientName || null,
            patientSyncId: raw.patientSyncId || null,
            deletedAt: raw.deletedAt || null,
            clinicCanonical: String(clinicCanonical || ''),
          }
        : null)
    if (!fields || !pgText(fields.syncId)) {
      console.warn('[WhatsAppSync] Omitido registro sin syncId')
      continue
    }
    try {
      if (isNoShowStatus(fields.status)) {
        await markAppointmentNoShowMirror(clinicId, fields)
      } else if (isFutureAppointmentStatus(fields.status)) {
        await upsertFutureAppointmentMirror(clinicId, fields)
      } else {
        // cancelada / completada / soft-delete → actualiza status en espejo
        await updateAppointmentStatusMirror(clinicId, fields)
      }
      pendingMirrorBySyncId.delete(fields.syncId)
      processed += 1
    } catch (error) {
      failed += 1
      const info = logMirrorFailure(error, {
        operation: isNoShowStatus(fields.status)
          ? 'markNoShow'
          : isFutureAppointmentStatus(fields.status)
            ? 'upsertFuture'
            : 'statusUpdate',
        syncId: fields.syncId,
        clinicId: String(clinicId),
      })
      enqueuePendingMirror(clinicCanonical, fields, info)
    }
  }
  return {
    ok: failed === 0,
    processed,
    failed,
    pending: pendingMirrorBySyncId.size,
    clinicId,
  }
}
