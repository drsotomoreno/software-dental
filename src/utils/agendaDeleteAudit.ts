import { getStoredApiAuth } from '@/services/apiAuthService'
import type { AppointmentDeleteSource } from '@/types/appointment'

const AGENDA_SESSION_KEY = 'mhd_agenda_actor_session_v1'

/** Id estable por pestaña para trazar quién invocó tombstone. */
export function getAgendaActorSessionId(): string {
  if (typeof window === 'undefined') return 'ssr'
  try {
    let id = sessionStorage.getItem(AGENDA_SESSION_KEY)
    if (!id) {
      id =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `sess-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      sessionStorage.setItem(AGENDA_SESSION_KEY, id)
    }
    return id
  } catch {
    return 'session-unavailable'
  }
}

export function getAgendaActorUserId(): string {
  return String(getStoredApiAuth()?.user?.id || '').trim() || 'anonymous'
}

export type AppointmentTombstoneMeta = {
  source: AppointmentDeleteSource
  actorUserId: string
  actorSessionId: string
  timestamp: string
}

export function buildAppointmentTombstoneMeta(
  source: AppointmentDeleteSource = 'unknown',
): AppointmentTombstoneMeta {
  return {
    source,
    actorUserId: getAgendaActorUserId(),
    actorSessionId: getAgendaActorSessionId(),
    timestamp: new Date().toISOString(),
  }
}

export function logAppointmentTombstone(meta: AppointmentTombstoneMeta & { syncId?: string; id?: string | number }) {
  console.info(
    '[agenda] tombstoneAppointment',
    JSON.stringify({
      source: meta.source,
      actorUserId: meta.actorUserId,
      actorSessionId: meta.actorSessionId,
      timestamp: meta.timestamp,
      syncId: meta.syncId || null,
      id: meta.id ?? null,
    }),
  )
}
