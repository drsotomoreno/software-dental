/**
 * Respaldo local de nombres de silla elegidos por el usuario.
 * Sobrevive a pulls que aún traen «Silla 1» de fábrica desde el servidor.
 */
import { db } from '@/db/database'
import { getCurrentClinicId } from '@/services/clinicalSyncState'
import { isActiveScheduleColumn } from '@/types/appointment'
import { isFactorySeedChairName } from '@/utils/agendaMergeRules'

export const CHAIR_NAMES_STORAGE_PREFIX = 'mhd_chair_names_v1_'

export function chairNamesStorageKey(clinicId: string): string {
  const safe = String(clinicId || '')
    .trim()
    .replace(/[^a-zA-Z0-9._@-]+/g, '_')
  return `${CHAIR_NAMES_STORAGE_PREFIX}${safe || 'anon'}`
}

export function readChairNamePreferences(clinicId?: string | null): Record<string, string> {
  if (typeof localStorage === 'undefined') return {}
  const id = String(clinicId || getCurrentClinicId() || '').trim()
  if (!id) return {}
  try {
    const raw = localStorage.getItem(chairNamesStorageKey(id))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, string> = {}
    for (const [columnId, name] of Object.entries(parsed)) {
      const trimmed = String(name || '').trim()
      if (!columnId || !trimmed) continue
      out[String(columnId)] = trimmed
    }
    return out
  } catch {
    return {}
  }
}

export function rememberChairName(
  columnId: string,
  name: string,
  clinicId?: string | null,
): void {
  if (typeof localStorage === 'undefined') return
  const id = String(clinicId || getCurrentClinicId() || '').trim()
  if (!id) return
  const trimmed = String(name || '').trim()
  const col = String(columnId || '').trim()
  if (!col || !trimmed) return
  const current = readChairNamePreferences(id)
  current[col] = trimmed
  try {
    localStorage.setItem(chairNamesStorageKey(id), JSON.stringify(current))
  } catch {
    /* ignore quota */
  }
}

export function forgetChairName(columnId: string, clinicId?: string | null): void {
  if (typeof localStorage === 'undefined') return
  const id = String(clinicId || getCurrentClinicId() || '').trim()
  if (!id) return
  const col = String(columnId || '').trim()
  if (!col) return
  const current = readChairNamePreferences(id)
  if (!(col in current)) return
  delete current[col]
  try {
    localStorage.setItem(chairNamesStorageKey(id), JSON.stringify(current))
  } catch {
    /* ignore */
  }
}

/**
 * Reaplica nombres recordados sobre Dexie si el pull/seed volvió a «Silla 1».
 * Marca pendingSync para reenviar el rename del usuario al servidor.
 */
export async function applyRememberedChairNames(): Promise<number> {
  const clinicId = getCurrentClinicId()
  if (!clinicId) return 0
  const prefs = readChairNamePreferences(clinicId)
  const ids = Object.keys(prefs)
  if (ids.length === 0) return 0

  let fixed = 0
  const now = new Date().toISOString()
  for (const columnId of ids) {
    const preferred = prefs[columnId]
    if (!preferred || isFactorySeedChairName(preferred)) continue
    const row = await db.scheduleColumns.get(columnId)
    if (!row || !isActiveScheduleColumn(row)) continue
    if (String(row.name || '').trim() === preferred) continue
    await db.scheduleColumns.put({
      ...row,
      name: preferred,
      clinicId: row.clinicId || clinicId,
      syncId: row.syncId || columnId,
      updatedAt: now,
      pendingSync: true,
    })
    fixed += 1
  }
  return fixed
}
