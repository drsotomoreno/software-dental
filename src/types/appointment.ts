import type { ProcedureType } from '@/constants/procedures'

/** Flujos que pueden marcar explicitDelete en agenda. */
export type AppointmentDeleteSource =
  | 'eliminar_cita'
  | 'cortar_pegar'
  | 'api_delete'
  | 'unknown'

export type AppointmentStatus =
  | 'programada'
  | 'confirmada'
  | 'en_atencion'
  | 'completada'
  | 'cancelada'
  | 'no_asistio'

export interface Appointment {
  id?: number | string
  patientName: string
  /** Teléfono de contacto para recordatorios WhatsApp */
  patientPhone?: string
  procedureType: ProcedureType
  startTime: string
  endTime: string
  /** ID de la silla / consultorio (columna dinámica) */
  columnId: string
  notes?: string
  status: AppointmentStatus
  /** Vínculo opcional al registro de paciente */
  patientId?: string
  /** syncId del paciente en el origen (para remapear el id Dexie local). */
  patientSyncId?: string
  createdAt: string
  updatedAt: string
  /** Identidad estable entre dispositivos (no es el id Dexie). */
  syncId?: string
  clinicId?: string
  pendingSync?: boolean
  lastSyncedAt?: string
  /** Tumba suave: la cita no se muestra pero sí se replica el borrado. */
  deletedAt?: string
  /** Solo un borrado pedido por el usuario puede tumbar la cita en el servidor. */
  explicitDelete?: boolean
  /**
   * Restauración desde «Citas eliminadas». El merge servidor solo revive tumbas
   * explícitas si llega esta bandera (evita que un Dexie vacío deshaga borrados).
   */
  explicitRestore?: boolean
  /** Origen del tombstone (auditoría / papelera). */
  deleteSource?: AppointmentDeleteSource
  /** Usuario que marcó explicitDelete (id de sesión API). */
  deletedByUserId?: string
  /** Pestaña/sesión de navegador que invocó el borrado. */
  deletedBySessionId?: string
  /** ISO del momento del tombstone (redundante con deletedAt; útil en payload sync). */
  deleteTimestamp?: string
  /** Espejo WhatsApp: el paciente confirmó por plantilla. */
  confirmedByPatient?: boolean
  /**
   * Respuesta WhatsApp al recordatorio:
   * `confirmed` | `reschedule_requested` | null/undefined si aún no respondió.
   */
  whatsappResponseStatus?: 'confirmed' | 'reschedule_requested' | string | null
  whatsappResponseAt?: string | null
  reminder48hSentAt?: string | null
  reminder24hSentAt?: string | null
}

export function isActiveAppointment(appointment: Pick<Appointment, 'deletedAt'>): boolean {
  return !appointment.deletedAt
}

/** Columna dinámica del scheduler (silla / consultorio) */
export interface ScheduleColumn {
  id: string
  name: string
  order: number
  createdAt: string
  updatedAt: string
  /** Identidad de sync (= id estable de silla). */
  syncId?: string
  clinicId?: string
  pendingSync?: boolean
  lastSyncedAt?: string
  deletedAt?: string
  /** Solo un borrado pedido por el usuario puede tumbar la silla en el servidor. */
  explicitDelete?: boolean
}

export function isActiveScheduleColumn(column: Pick<ScheduleColumn, 'deletedAt'>): boolean {
  return !column.deletedAt
}

export interface CreateAppointmentInput {
  patientName: string
  patientPhone?: string
  patientId?: string
  procedureType: ProcedureType
  startTime: string
  endTime: string
  columnId: string
  notes?: string
}

export interface CreateColumnInput {
  name: string
}
