/**
 * Citas, sillas y bloqueos: una tumba solo vale si el usuario la pidió
 * (explicitDelete). Un deletedAt suelto —Dexie vacío, merge o push parcial—
 * no puede borrar la agenda.
 */
import { mergeSyncedRecordNonDestructive } from './clinicalSyncMerge.js'

function stamp(record) {
  const deleted = Date.parse(record?.deletedAt || '') || 0
  const updated = Date.parse(record?.updatedAt || '') || 0
  return Math.max(deleted, updated)
}

/** Nombre visible de silla (payload sync o fila Dexie). */
export function agendaEntityDisplayName(record) {
  if (!record || typeof record !== 'object') return ''
  const payload = record.payload && typeof record.payload === 'object' ? record.payload : null
  return String(payload?.name ?? record.name ?? '').trim()
}

/**
 * ACK de silla solo si el store ya refleja el nombre entrante.
 * Evita limpiar pendingSync en el cliente cuando el LWW rechazó el rename
 * (existencia del syncId no basta → F5 devolvía «Silla 1»).
 */
export function shouldAckScheduleColumn(stored, incoming) {
  if (!stored || !incoming) return false
  if (agendaEntityDisplayName(stored) !== agendaEntityDisplayName(incoming)) return false
  return stamp(stored) >= stamp(incoming)
}

/**
 * Tras aplicar remoto en empate de stamp, conservar el nombre local
 * (anti-regresión «Consultorio 1» → «Silla 1» en F5).
 * Si el remoto es estrictamente más nuevo, gana su nombre.
 */
export function preferLocalChairNameOnStampTie(local, applied) {
  if (!local || !applied || typeof local !== 'object' || typeof applied !== 'object') {
    return applied
  }
  if (stamp(applied) > stamp(local)) return applied
  const localName = agendaEntityDisplayName(local)
  if (!localName) return applied
  if (localName === agendaEntityDisplayName(applied)) return applied
  return { ...applied, name: local.name }
}

export function isExplicitAgendaDelete(record) {
  if (!record || typeof record !== 'object') return false
  const payload = record.payload && typeof record.payload === 'object' ? record.payload : {}
  const flagged = payload.explicitDelete === true || record.explicitDelete === true
  if (!flagged) return false
  return Boolean(record.deletedAt || payload.deletedAt)
}

/** Respuesta de pull: tumba no explícita vuelve como cita/silla viva. */
export function deliverAgendaRecord(record) {
  if (!record || typeof record !== 'object') return record
  if (isExplicitAgendaDelete(record)) return record
  const payloadDeleted = record.payload && record.payload.deletedAt
  if (!record.deletedAt && !payloadDeleted) return record
  const payload = { ...(record.payload || {}) }
  delete payload.explicitDelete
  payload.deletedAt = null
  return { ...record, deletedAt: null, payload }
}

export function deliverAgendaList(rows) {
  return (Array.isArray(rows) ? rows : []).filter(Boolean).map((row) => deliverAgendaRecord(row))
}

/**
 * Merge servidor. Una tumba explícita más nueva se queda.
 * Una tumba sin bandera se descarta y la cita viva permanece.
 */
export function mergeAgendaServerRecord(prev, next) {
  if (!next || typeof next !== 'object') return prev || next

  if (isExplicitAgendaDelete(next)) {
    const deletedAt = String(next.deletedAt || next.payload?.deletedAt || new Date().toISOString())
    const stamped = {
      ...next,
      deletedAt,
      payload: { ...(next.payload || {}), explicitDelete: true, deletedAt },
    }
    if (!prev) return stamped
    if (!isExplicitAgendaDelete(prev) && stamp(stamped) < stamp(prev)) return prev
    const merged = mergeSyncedRecordNonDestructive(prev, stamped, { preferNextMeta: true })
    return {
      ...merged,
      deletedAt,
      payload: { ...(merged.payload || {}), explicitDelete: true, deletedAt },
    }
  }

  const activePayload = { ...(next.payload || {}) }
  delete activePayload.explicitDelete
  activePayload.deletedAt = null
  const active = { ...next, deletedAt: null, payload: activePayload }

  if (isExplicitAgendaDelete(prev)) return prev
  if (!prev) return active

  const prevLive =
    prev.deletedAt || prev.payload?.deletedAt
      ? {
          ...prev,
          deletedAt: null,
          payload: { ...(prev.payload || {}), deletedAt: null },
        }
      : prev
  delete prevLive.payload?.explicitDelete

  if (stamp(active) < stamp(prevLive)) return prevLive
  const merged = mergeSyncedRecordNonDestructive(prevLive, active, { preferNextMeta: true })
  const payload = { ...(merged.payload || {}) }
  delete payload.explicitDelete
  payload.deletedAt = null
  return { ...merged, deletedAt: null, payload }
}
