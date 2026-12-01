/**
 * Respaldo de emergencia de agenda (logout/build purge cuando el push falla).
 * Ciclo de vida estricto — ver plan Blindar agenda clínica.
 */
import type { ClinicalSyncRecord } from '@/types/clinicalSync'

export const MHD_AGENDA_EMERGENCY_KEY = 'mhd_agenda_emergency'

/** Margen bajo el límite típico de fetch keepalive (~64 KiB). */
export const AGENDA_KEEPALIVE_MAX_BYTES = 48 * 1024

export type AgendaEmergencyEntity = 'appointment' | 'scheduleColumn' | 'scheduleBlock'

export type AgendaEmergencyRow = {
  syncId: string
  entity: AgendaEmergencyEntity
  updatedAt: string
  deletedAt?: string | null
  serverUpdatedAt?: string | null
  payload: Record<string, unknown>
}

export type AgendaEmergencySnapshot = {
  timestamp: string
  clinicId: string
  rows: AgendaEmergencyRow[]
}

export function stampOfAgendaRow(row: {
  updatedAt?: string | null
  deletedAt?: string | null
  serverUpdatedAt?: string | null
}): number {
  const deleted = Date.parse(String(row.deletedAt || '')) || 0
  const updated = Date.parse(String(row.updatedAt || '')) || 0
  const server = Date.parse(String(row.serverUpdatedAt || '')) || 0
  return Math.max(deleted, updated, server)
}

/**
 * Solo aplicar emergency si su stamp es estrictamente más nuevo que Dexie y servidor.
 * Cualquier deletedAt remoto/local más reciente gana → no resucitar ni reescribir.
 */
export function shouldApplyEmergencyRow(
  emergency: Pick<AgendaEmergencyRow, 'updatedAt' | 'deletedAt' | 'serverUpdatedAt'>,
  local?: Pick<AgendaEmergencyRow, 'updatedAt' | 'deletedAt' | 'serverUpdatedAt'> | null,
  remote?: Pick<AgendaEmergencyRow, 'updatedAt' | 'deletedAt' | 'serverUpdatedAt'> | null,
): boolean {
  const emergencyStamp = stampOfAgendaRow(emergency)
  if (!emergencyStamp) return false

  const localStamp = local ? stampOfAgendaRow(local) : 0
  const remoteStamp = remote ? stampOfAgendaRow(remote) : 0

  if (remote?.deletedAt) {
    const remoteDeleted = Date.parse(String(remote.deletedAt)) || 0
    const emergencyDeleted = Date.parse(String(emergency.deletedAt || '')) || 0
    if (remoteDeleted > 0 && remoteDeleted >= emergencyDeleted && remoteDeleted >= emergencyStamp) {
      return false
    }
  }

  if (local?.deletedAt) {
    const localDeleted = Date.parse(String(local.deletedAt)) || 0
    const emergencyDeleted = Date.parse(String(emergency.deletedAt || '')) || 0
    if (localDeleted > 0 && localDeleted >= emergencyDeleted && localDeleted >= emergencyStamp) {
      return false
    }
  }

  return emergencyStamp > localStamp && emergencyStamp > remoteStamp
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length
  // Fallback sin Buffer (navegador / tests mínimos).
  return unescape(encodeURIComponent(text)).length
}

export function isKeepaliveSafePayload(bodyJson: string, maxBytes = AGENDA_KEEPALIVE_MAX_BYTES): boolean {
  return utf8ByteLength(bodyJson) <= maxBytes
}

export function readAgendaEmergency(): AgendaEmergencySnapshot | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(MHD_AGENDA_EMERGENCY_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as AgendaEmergencySnapshot
    if (!parsed || typeof parsed !== 'object') return null
    if (!parsed.clinicId || !Array.isArray(parsed.rows)) return null
    return parsed
  } catch {
    return null
  }
}

export function writeAgendaEmergency(snapshot: AgendaEmergencySnapshot): void {
  if (typeof localStorage === 'undefined') return
  localStorage.setItem(MHD_AGENDA_EMERGENCY_KEY, JSON.stringify(snapshot))
}

export function clearAgendaEmergency(): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.removeItem(MHD_AGENDA_EMERGENCY_KEY)
  } catch {
    /* ignore */
  }
}

/** Conserva solo filas cuyos syncId aún no fueron confirmados por el servidor. */
export function pruneAgendaEmergency(confirmedSyncIds: Iterable<string>): AgendaEmergencySnapshot | null {
  const confirmed = new Set([...confirmedSyncIds].map(String))
  const current = readAgendaEmergency()
  if (!current) return null
  const remaining = current.rows.filter((row) => !confirmed.has(row.syncId))
  if (remaining.length === 0) {
    clearAgendaEmergency()
    return null
  }
  const next = { ...current, rows: remaining }
  writeAgendaEmergency(next)
  return next
}

export function emergencyRowFromSyncRecord(
  entity: AgendaEmergencyEntity,
  record: ClinicalSyncRecord,
): AgendaEmergencyRow {
  return {
    syncId: record.syncId,
    entity,
    updatedAt: record.updatedAt,
    deletedAt: record.deletedAt ?? null,
    serverUpdatedAt: (record as { serverUpdatedAt?: string }).serverUpdatedAt ?? null,
    payload: { ...record.payload },
  }
}

export function syncRecordFromEmergencyRow(
  row: AgendaEmergencyRow,
  clinicId: string,
): ClinicalSyncRecord {
  return {
    syncId: row.syncId,
    clinicId,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? null,
    payload: { ...row.payload, syncId: row.syncId, clinicId },
  }
}
