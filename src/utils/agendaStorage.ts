import { db } from '@/db/database'
import { getStoredApiAuth } from '@/services/apiAuthService'
import { getCurrentClinicId } from '@/services/clinicalSyncState'
import type { Appointment, AppointmentDeleteSource, CreateAppointmentInput } from '@/types/appointment'
import { isActiveAppointment } from '@/types/appointment'
import {
  buildAppointmentTombstoneMeta,
  logAppointmentTombstone,
} from '@/utils/agendaDeleteAudit'

/** Legacy global key — se limpia en wipe; ya no se escribe. */
export const CITAS_STORAGE_KEY_LEGACY = 'citas_dental'

/** @deprecated Use citasStorageKey() — se mantiene por compatibilidad de imports. */
export const CITAS_STORAGE_KEY = CITAS_STORAGE_KEY_LEGACY

export function citasStorageKey(userId?: string | null): string {
  const authId = userId || getStoredApiAuth()?.user?.id || 'anon'
  const safe = String(authId).trim().replace(/[^a-zA-Z0-9._@-]+/g, '_') || 'anon'
  return `citas_dental_${safe}`
}

export const AGENDA_RENDER_EVENT = 'agenda:render-citas'
export const AGENDA_REASIGNAR_EVENT = 'agenda:reasignar-cita'

export function getCitasFromStorage(): Appointment[] {
  if (typeof window === 'undefined') return []
  try {
    const raw =
      localStorage.getItem(citasStorageKey()) ||
      localStorage.getItem(CITAS_STORAGE_KEY_LEGACY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as Appointment[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function saveCitasToStorage(citas: Appointment[]): void {
  if (typeof window === 'undefined') return
  localStorage.setItem(citasStorageKey(), JSON.stringify(citas))
  try {
    localStorage.removeItem(CITAS_STORAGE_KEY_LEGACY)
  } catch {
    /* ignore */
  }
}

/** Sincroniza IndexedDB → localStorage (clave citas_dental_${userId}). */
export async function syncCitasToLocalStorage(): Promise<Appointment[]> {
  const clinicId = getCurrentClinicId()
  const rows = await db.appointments.toArray()
  const { rowBelongsToClinicScope } = await import('@/services/clinicLocalIsolation')
  const all = rows.filter((row) => {
    if (!isActiveAppointment(row)) return false
    if (!clinicId) return false
    if (!row.clinicId) return true
    return rowBelongsToClinicScope(row.clinicId, clinicId)
  })
  saveCitasToStorage(all)
  return all
}

export function renderCitas(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(AGENDA_RENDER_EVENT))
}

/** Resuelve id real en IndexedDB (soporta id Dexie numérico o índice legacy en localStorage). */
async function resolveAppointmentId(idOrIndex: string | number): Promise<string | number | null> {
  if (typeof idOrIndex === 'string') {
    const byString = await db.appointments.get(idOrIndex)
    if (byString) return idOrIndex
    if (/^\d+$/.test(idOrIndex)) {
      const byNumber = await db.appointments.get(Number(idOrIndex))
      if (byNumber) return Number(idOrIndex)
    }
    return idOrIndex
  }

  const byPrimaryKey = await db.appointments.get(idOrIndex)
  if (byPrimaryKey) return idOrIndex

  const citas = getCitasFromStorage()
  const cita = citas[idOrIndex]
  return cita?.id ?? null
}

export type TombstoneAppointmentOptions = {
  source?: AppointmentDeleteSource
}

/**
 * Marca la cita como eliminada (tumba) para replicar el borrado sin perder el syncId.
 * Exige metadatos de trazabilidad (source / actor / timestamp).
 */
export async function tombstoneAppointment(
  id: number | string,
  options: TombstoneAppointmentOptions = {},
): Promise<boolean> {
  const existing = await db.appointments.get(id)
  if (!existing && typeof id === 'number') {
    const asString = await db.appointments.get(String(id))
    if (asString?.id != null) return tombstoneAppointment(asString.id, options)
    return false
  }
  if (!existing?.id) return false
  if (existing.deletedAt) return true

  const meta = buildAppointmentTombstoneMeta(options.source || 'unknown')
  logAppointmentTombstone({
    ...meta,
    id: existing.id,
    syncId: existing.syncId,
  })

  await db.appointments.update(existing.id, {
    deletedAt: meta.timestamp,
    updatedAt: meta.timestamp,
    explicitDelete: true,
    deleteSource: meta.source,
    deletedByUserId: meta.actorUserId,
    deletedBySessionId: meta.actorSessionId,
    deleteTimestamp: meta.timestamp,
    pendingSync: true,
  })
  return true
}

/**
 * Restaura una cita con explicitDelete (papelera de agenda).
 */
export async function restoreTombstonedAppointment(id: number | string): Promise<boolean> {
  const existing = await db.appointments.get(id)
  if (!existing?.id) return false
  if (!existing.deletedAt && existing.explicitDelete !== true) return true

  const now = new Date().toISOString()
  const next: Appointment = {
    ...existing,
    updatedAt: now,
    pendingSync: true,
    // Señala al merge servidor que es restauración de papelera (no Dexie vacío).
    explicitRestore: true,
  }
  delete next.deletedAt
  delete next.explicitDelete
  delete next.deleteSource
  delete next.deletedByUserId
  delete next.deletedBySessionId
  delete next.deleteTimestamp
  await db.appointments.put(next)

  console.info(
    '[agenda] restoreTombstonedAppointment',
    JSON.stringify({ id: existing.id, syncId: existing.syncId || null }),
  )
  return true
}

/**
 * Elimina una cita por id o índice del array en localStorage.
 * Pide confirmación; la cita queda en «Citas eliminadas recientemente».
 */
export async function eliminarCita(idOrIndex: string | number): Promise<boolean> {
  const confirmed = window.confirm(
    '¿Eliminar esta cita? Podrá restaurarla desde «Citas eliminadas recientemente».',
  )
  if (!confirmed) return false

  const id = await resolveAppointmentId(idOrIndex)
  if (id == null) return false

  const removed = await tombstoneAppointment(id, { source: 'eliminar_cita' })
  if (!removed) return false

  await syncCitasToLocalStorage()
  renderCitas()
  try {
    const { pushAgendaNow } = await import('@/services/clinicalSyncService')
    await pushAgendaNow({ writeEmergencyOnFailure: true })
  } catch {
    /* best-effort */
  }
  return true
}

/**
 * Carga los datos de la cita en el formulario para reprogramar (sin guardar aún).
 */
export function reasignarCita(idOrIndex: string | number): void {
  void (async () => {
    const id = await resolveAppointmentId(idOrIndex)
    if (id == null) return

    window.dispatchEvent(
      new CustomEvent(AGENDA_REASIGNAR_EVENT, {
        detail: { id: String(id) },
      }),
    )
  })()
}

/**
 * Actualiza una cita existente en IndexedDB y localStorage (sin duplicar).
 */
export async function guardarCitaReasignada(
  id: string | number,
  input: CreateAppointmentInput,
): Promise<void> {
  const existing = await db.appointments.get(id)
  if (!existing) throw new Error('Cita no encontrada')

  await db.appointments.update(id, {
    ...input,
    status: existing.status,
    updatedAt: new Date().toISOString(),
  })

  await syncCitasToLocalStorage()
  renderCitas()
  try {
    const { pushAgendaNow } = await import('@/services/clinicalSyncService')
    await pushAgendaNow({ writeEmergencyOnFailure: true })
  } catch {
    /* best-effort */
  }
}

export function setupAgendaAppGlobals(): void {
  if (typeof window === 'undefined') return

  const win = window as Window & {
    eliminarCita?: typeof eliminarCita
    reasignarCita?: typeof reasignarCita
    renderCitas?: typeof renderCitas
    getCitasDental?: typeof getCitasFromStorage
  }

  win.eliminarCita = eliminarCita
  win.reasignarCita = reasignarCita
  win.renderCitas = renderCitas
  win.getCitasDental = getCitasFromStorage
}
