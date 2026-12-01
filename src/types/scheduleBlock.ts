/** Bloqueo de agenda — día completo o rango horario */
export type ScheduleBlockType = 'full_day' | 'time_range'

export interface ScheduleBlock {
  id?: number | string
  /** Fecha yyyy-MM-dd */
  date: string
  type: ScheduleBlockType
  /** HH:mm — solo para time_range */
  startTime?: string
  /** HH:mm — solo para time_range */
  endTime?: string
  /** Si no se define, aplica a todas las sillas/consultorios */
  columnId?: string
  reason?: string
  createdAt: string
  updatedAt: string
  /** Identidad estable entre dispositivos (no es el id Dexie autoincrement). */
  syncId?: string
  clinicId?: string
  pendingSync?: boolean
  lastSyncedAt?: string
  /** Tumba suave: el bloqueo no se muestra pero sí se replica el borrado. */
  deletedAt?: string
  /** Solo un borrado pedido por el usuario puede tumbar el bloqueo en el servidor. */
  explicitDelete?: boolean
}

export function isActiveScheduleBlock(block: Pick<ScheduleBlock, 'deletedAt'>): boolean {
  return !block.deletedAt
}

export interface CreateScheduleBlockInput {
  date: string
  type: ScheduleBlockType
  startTime?: string
  endTime?: string
  columnId?: string
  reason?: string
}
