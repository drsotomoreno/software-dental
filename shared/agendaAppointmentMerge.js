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

const FACTORY_SEED_CHAIR_NAMES = new Set(['Silla 1', 'Silla 2', 'Consultorio 3'])

export function isFactorySeedChairName(name) {
  return FACTORY_SEED_CHAIR_NAMES.has(String(name || '').trim())
}

/**
 * El nombre de silla lo decide el usuario.
 * Un remoto de fábrica («Silla 1») nunca pisa un rename local («Consultorio 1»),
 * aunque traiga stamp más nuevo.
 */
export function resolveUserOwnedChairName(input = {}) {
  const localName = String(input.localName || '').trim()
  const remoteName = String(input.remoteName || '').trim()
  if (!localName) return remoteName
  if (!remoteName || localName === remoteName) return localName
  if (!isFactorySeedChairName(localName) && isFactorySeedChairName(remoteName)) {
    return localName
  }
  const localStamp = Number(input.localStamp) || 0
  const remoteStamp = Number(input.remoteStamp) || 0
  if (localStamp >= remoteStamp) return localName
  return remoteName
}

/**
 * Tras merge LWW, conservar el nombre que el usuario ya personalizó.
 */
export function preferLocalChairNameOnStampTie(local, applied) {
  if (!local || !applied || typeof local !== 'object' || typeof applied !== 'object') {
    return applied
  }
  const resolved = resolveUserOwnedChairName({
    localName: agendaEntityDisplayName(local),
    remoteName: agendaEntityDisplayName(applied),
    localStamp: stamp(local),
    remoteStamp: stamp(applied),
  })
  const appliedName = agendaEntityDisplayName(applied)
  if (resolved === appliedName) return applied
  if (applied.payload && typeof applied.payload === 'object') {
    return {
      ...applied,
      name: resolved,
      payload: { ...applied.payload, name: resolved },
      // Conservar stamp local del rename para que el siguiente push gane en el servidor.
      updatedAt: local.updatedAt || applied.updatedAt,
    }
  }
  return { ...applied, name: resolved, updatedAt: local.updatedAt || applied.updatedAt }
}

export function isExplicitAgendaDelete(record) {
  if (!record || typeof record !== 'object') return false
  const payload = record.payload && typeof record.payload === 'object' ? record.payload : {}
  const flagged = payload.explicitDelete === true || record.explicitDelete === true
  if (!flagged) return false
  return Boolean(record.deletedAt || payload.deletedAt)
}

/** Restauración pedida desde la papelera («Citas eliminadas»). */
export function isExplicitAgendaRestore(record) {
  if (!record || typeof record !== 'object') return false
  const payload = record.payload && typeof record.payload === 'object' ? record.payload : {}
  return payload.explicitRestore === true || record.explicitRestore === true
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
  delete activePayload.explicitRestore
  activePayload.deletedAt = null
  const active = { ...next, deletedAt: null, payload: activePayload }
  delete active.explicitRestore

  // Tumba explícita: solo revive con bandera de papelera + stamp >= (anti Dexie vacío).
  if (isExplicitAgendaDelete(prev)) {
    if (!isExplicitAgendaRestore(next) || stamp(active) < stamp(prev)) return prev
    const merged = mergeSyncedRecordNonDestructive(prev, active, { preferNextMeta: true })
    const payload = { ...(merged.payload || {}) }
    delete payload.explicitDelete
    delete payload.explicitRestore
    delete payload.deleteSource
    delete payload.deletedByUserId
    delete payload.deletedBySessionId
    delete payload.deleteTimestamp
    payload.deletedAt = null
    return { ...merged, deletedAt: null, payload }
  }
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
  delete payload.explicitRestore
  payload.deletedAt = null
  return { ...merged, deletedAt: null, payload }
}

/**
 * Merge de sillas: LWW normal + el nombre personalizado del usuario no vuelve a «Silla 1».
 */
export function mergeScheduleColumnServerRecord(prev, next) {
  const merged = mergeAgendaServerRecord(prev, next)
  if (!prev || !merged) return merged
  const protectedName = preferLocalChairNameOnStampTie(prev, merged)
  return protectedName
}
