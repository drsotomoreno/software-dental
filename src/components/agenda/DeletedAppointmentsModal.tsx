import { useLiveQuery } from 'dexie-react-hooks'
import { useMemo, useState } from 'react'
import { db } from '@/db/database'
import { getCurrentClinicId } from '@/services/clinicalSyncState'
import type { Appointment } from '@/types/appointment'
import { formatYmdEs } from '@/utils/agendaLocalDate'
import {
  restoreTombstonedAppointment,
  syncCitasToLocalStorage,
  renderCitas,
} from '@/utils/agendaStorage'

const RECENT_MS = 30 * 24 * 60 * 60 * 1000

function isRecentlyDeleted(apt: Appointment, nowMs: number): boolean {
  if (!apt.deletedAt && apt.explicitDelete !== true) return false
  const stamp = Date.parse(String(apt.deletedAt || apt.deleteTimestamp || apt.updatedAt || ''))
  if (!Number.isFinite(stamp)) return true
  return nowMs - stamp <= RECENT_MS
}

interface DeletedAppointmentsModalProps {
  isOpen: boolean
  onClose: () => void
  onRestored?: () => void
}

export function DeletedAppointmentsModal({
  isOpen,
  onClose,
  onRestored,
}: DeletedAppointmentsModalProps) {
  const [restoringId, setRestoringId] = useState<string | number | null>(null)
  const [error, setError] = useState('')
  const nowMs = useMemo(() => Date.now(), [isOpen])

  const rows = useLiveQuery(async () => {
    if (!isOpen) return []
    const clinicId = getCurrentClinicId()
    const { rowBelongsToClinicScope } = await import('@/services/clinicLocalIsolation')
    const all = await db.appointments.toArray()
    return all
      .filter((apt) => isRecentlyDeleted(apt, nowMs))
      .filter((apt) => {
        if (!clinicId) return true
        if (!apt.clinicId) return true
        return rowBelongsToClinicScope(apt.clinicId, clinicId)
      })
      .sort((a, b) =>
        String(b.deletedAt || b.updatedAt || '').localeCompare(
          String(a.deletedAt || a.updatedAt || ''),
        ),
      )
  }, [isOpen, nowMs])

  if (!isOpen) return null

  const handleRestore = async (apt: Appointment) => {
    if (apt.id == null) return
    setError('')
    setRestoringId(apt.id)
    try {
      const ok = await restoreTombstonedAppointment(apt.id)
      if (!ok) {
        setError('No se pudo restaurar la cita.')
        return
      }
      await syncCitasToLocalStorage()
      renderCitas()
      try {
        const { pushAgendaNow } = await import('@/services/clinicalSyncService')
        await pushAgendaNow({ writeEmergencyOnFailure: true })
      } catch {
        /* best-effort */
      }
      onRestored?.()
    } catch (restoreError) {
      setError(
        restoreError instanceof Error
          ? restoreError.message
          : 'Error al restaurar la cita.',
      )
    } finally {
      setRestoringId(null)
    }
  }

  const list = rows ?? []

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-xl bg-white shadow-xl"
        role="dialog"
        aria-label="Citas eliminadas recientemente"
      >
        <div className="border-b border-slate-200 px-5 py-4">
          <h3 className="text-lg font-semibold text-slate-900">
            Citas eliminadas recientemente
          </h3>
          <p className="mt-1 text-sm text-slate-600">
            Últimos 30 días. Restaurar vuelve a mostrar la cita en la agenda y la sincroniza.
          </p>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-3">
          {error && (
            <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
              {error}
            </div>
          )}
          {rows === undefined ? (
            <p className="text-sm text-slate-500">Cargando…</p>
          ) : list.length === 0 ? (
            <p className="text-sm text-slate-500">No hay citas eliminadas recientes.</p>
          ) : (
            <ul className="space-y-2">
              {list.map((apt) => {
                const day = String(apt.startTime || '').slice(0, 10)
                const time = String(apt.startTime || '').slice(11, 16)
                return (
                  <li
                    key={String(apt.id ?? apt.syncId)}
                    className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">
                        {apt.patientName || 'Sin nombre'}
                      </p>
                      <p className="text-xs text-slate-600">
                        {day ? formatYmdEs(day) : '—'}
                        {time ? ` · ${time}` : ''}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Borrada: {apt.deletedAt ? new Date(apt.deletedAt).toLocaleString('es-CO') : '—'}
                        {apt.deleteSource ? ` · ${apt.deleteSource}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn-primary shrink-0 text-xs"
                      disabled={restoringId === apt.id}
                      onClick={() => void handleRestore(apt)}
                    >
                      {restoringId === apt.id ? 'Restaurando…' : 'Restaurar'}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <div className="border-t border-slate-200 px-5 py-3">
          <button type="button" className="btn-secondary w-full" onClick={onClose}>
            Cerrar
          </button>
        </div>
      </div>
    </div>
  )
}
