import {
  clinicalPersistenceState,
  type ClinicalCloudSyncStatus,
} from '@/hooks/useClinicalAutoSave'

interface ClinicalPersistenceBadgeProps {
  cloudSyncStatus?: ClinicalCloudSyncStatus
  className?: string
}

/** Indicador unificado: synced | pending_sync | error */
export function ClinicalPersistenceBadge({
  cloudSyncStatus = 'idle',
  className = '',
}: ClinicalPersistenceBadgeProps) {
  const persistence = clinicalPersistenceState(cloudSyncStatus)
  if (persistence === 'idle') return null

  if (cloudSyncStatus === 'syncing') {
    return (
      <span
        data-persistence="pending_sync"
        className={`inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 ${className}`}
      >
        <span
          className="h-3 w-3 animate-spin rounded-full border-2 border-slate-400 border-t-transparent"
          aria-hidden
        />
        Pendiente de confirmar
      </span>
    )
  }

  if (persistence === 'synced') {
    return (
      <span
        data-persistence="synced"
        className={`inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 ${className}`}
      >
        Sincronizado
      </span>
    )
  }

  if (persistence === 'pending_sync') {
    return (
      <span
        data-persistence="pending_sync"
        className={`inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 ${className}`}
      >
        Pendiente de confirmar
      </span>
    )
  }

  return (
    <span
      data-persistence="error"
      className={`inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 ${className}`}
    >
      Error al guardar
    </span>
  )
}
