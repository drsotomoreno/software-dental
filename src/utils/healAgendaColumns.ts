/**
 * Tras purge / inicio forzado, las sillas pueden faltar localmente mientras las
 * citas del servidor conservan su columnId. NUNCA se altera appointment.columnId:
 * se recrea la silla con el mismo id para que el grid vuelva a pintarla.
 */
import { db } from '@/db/database'
import { isActiveAppointment, isActiveScheduleColumn } from '@/types/appointment'
import { isActiveScheduleBlock } from '@/types/scheduleBlock'
import { renderCitas, syncCitasToLocalStorage } from '@/utils/agendaStorage'
import { planMissingScheduleColumnIds } from '@/utils/agendaMergeRules'

export { planMissingScheduleColumnIds }

/** IDs estables para el seed por defecto (sobreviven recreación de Dexie). */
export const DEFAULT_SCHEDULE_COLUMN_IDS = ['silla-1', 'silla-2', 'consultorio-3'] as const

export type HealAgendaColumnsResult = {
  recreatedColumns: number
  columnIds: string[]
}

export async function healOrphanAgendaColumnIds(): Promise<HealAgendaColumnsResult> {
  const allColumns = await db.scheduleColumns.toArray()
  const columns = allColumns.filter(isActiveScheduleColumn)
  const known = new Set(columns.map((column) => column.id))
  /** No resucitar una silla que el usuario borró a propósito. */
  const sealedDeletes = new Set(
    allColumns
      .filter((column) => Boolean(column.deletedAt) && column.explicitDelete === true)
      .map((column) => column.id),
  )

  const appointments = await db.appointments.toArray()
  const blocks = await db.scheduleBlocks.toArray()
  const referenced = [
    ...appointments.filter(isActiveAppointment).map((apt) => apt.columnId),
    ...blocks
      .filter(isActiveScheduleBlock)
      .map((block) => block.columnId)
      .filter(Boolean),
  ]

  const missingIds = planMissingScheduleColumnIds(known, referenced).filter(
    (columnId) => !sealedDeletes.has(columnId),
  )
  if (missingIds.length === 0) {
    return { recreatedColumns: 0, columnIds: [] }
  }

  const now = new Date().toISOString()
  const maxOrder =
    columns.length > 0 ? Math.max(...columns.map((column) => Number(column.order) || 0)) : -1
  let order = maxOrder

  for (const columnId of missingIds) {
    order += 1
    await db.scheduleColumns.put({
      id: columnId,
      syncId: columnId,
      name: 'Silla recuperada',
      order,
      createdAt: now,
      updatedAt: now,
      pendingSync: true,
    })
  }

  await syncCitasToLocalStorage()
  renderCitas()

  return { recreatedColumns: missingIds.length, columnIds: missingIds }
}
