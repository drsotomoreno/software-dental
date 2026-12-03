/**
 * Tras purge / inicio forzado, las sillas pueden faltar localmente mientras las
 * citas del servidor conservan su columnId. NUNCA se altera appointment.columnId:
 * se recrea la silla con el mismo id para que el grid vuelva a pintarla.
 *
 * Los nombres de silla los define el usuario. El sistema no renombra Consultorio 1/2
 * ni inventa columnas extra salvo un placeholder vacío tras pull fallido.
 */
import { db } from '@/db/database'
import { getCurrentClinicId } from '@/services/clinicalSyncState'
import { isActiveAppointment, isActiveScheduleColumn } from '@/types/appointment'
import { isActiveScheduleBlock } from '@/types/scheduleBlock'
import { renderCitas, syncCitasToLocalStorage } from '@/utils/agendaStorage'
import {
  planMissingScheduleColumnIds,
  planUnusedDefaultSeedColumnIds,
} from '@/utils/agendaMergeRules'

export { planMissingScheduleColumnIds, planUnusedDefaultSeedColumnIds }

/**
 * IDs históricos del seed agresivo (3 sillas). El seed nuevo solo crea `silla-1`
 * si el grid sigue vacío después del pull.
 */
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

/**
 * Quita solo sillas del seed automático intactas (id+nombre de fábrica) sin uso.
 * Nunca toca «Consultorio 1» / «Consultorio 2» ni cualquier rename del usuario.
 */
export async function pruneUnusedDefaultSeedColumns(): Promise<{ pruned: number; columnIds: string[] }> {
  const allColumns = await db.scheduleColumns.toArray()
  const active = allColumns.filter(isActiveScheduleColumn)
  const appointments = await db.appointments.toArray()
  const blocks = await db.scheduleBlocks.toArray()
  const referenced = [
    ...appointments.filter(isActiveAppointment).map((apt) => apt.columnId),
    ...blocks
      .filter(isActiveScheduleBlock)
      .map((block) => block.columnId)
      .filter(Boolean),
  ]
  const toPrune = planUnusedDefaultSeedColumnIds(active, referenced)
  if (toPrune.length === 0) {
    return { pruned: 0, columnIds: [] }
  }

  const clinicId = getCurrentClinicId() || undefined
  const now = new Date().toISOString()
  for (const columnId of toPrune) {
    const existing = active.find((column) => column.id === columnId)
    if (!existing) continue
    await db.scheduleColumns.put({
      ...existing,
      id: columnId,
      syncId: existing.syncId || columnId,
      clinicId: existing.clinicId || clinicId,
      deletedAt: now,
      updatedAt: now,
      pendingSync: true,
      explicitDelete: true,
    })
  }

  await syncCitasToLocalStorage()
  renderCitas()
  return { pruned: toPrune.length, columnIds: toPrune }
}
