import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '@/db/database'
import { getCurrentClinicId } from '@/services/clinicalSyncState'
import { generateId } from '@/utils'
import { isActiveScheduleColumn } from '@/types/appointment'

async function pushAgendaBestEffort(expectedSyncId?: string): Promise<boolean> {
  try {
    const { pushAgendaNow } = await import('@/services/clinicalSyncService')
    const result = await pushAgendaNow({ writeEmergencyOnFailure: true })
    if (!result.ok) return false
    if (
      expectedSyncId &&
      Array.isArray(result.acceptedSyncIds) &&
      result.acceptedSyncIds.length > 0 &&
      !result.acceptedSyncIds.includes(expectedSyncId)
    ) {
      return false
    }
    return true
  } catch (error) {
    console.warn('[agenda] pushAgendaNow (sillas) falló:', error)
    return false
  }
}

export function useScheduleColumns() {
  const columns = useLiveQuery(async () => {
    const all = await db.scheduleColumns.orderBy('order').toArray()
    return all.filter(isActiveScheduleColumn)
  })

  const addColumn = async (name: string) => {
    const clinicId = getCurrentClinicId()
    if (!clinicId) throw new Error('Inicie sesión para gestionar sillas.')
    const all = await db.scheduleColumns.orderBy('order').toArray()
    const now = new Date().toISOString()
    const maxOrder = all.length > 0 ? Math.max(...all.map((c) => c.order)) : -1
    const id = generateId()
    await db.scheduleColumns.add({
      id,
      syncId: id,
      name,
      order: maxOrder + 1,
      clinicId,
      createdAt: now,
      updatedAt: now,
      pendingSync: true,
    })
    await pushAgendaBestEffort()
  }

  const renameColumn = async (id: string, name: string) => {
    const clinicId = getCurrentClinicId()
    if (!clinicId) throw new Error('Inicie sesión para gestionar sillas.')
    const existing = await db.scheduleColumns.get(id)
    if (!existing || existing.deletedAt) {
      throw new Error('Silla no encontrada.')
    }
    const trimmed = name.trim()
    if (!trimmed) throw new Error('El nombre de la silla no puede estar vacío.')
    const syncId = existing.syncId || id
    const now = new Date().toISOString()
    // put completo + syncId estable: evita update parcial que no persiste el rename.
    await db.scheduleColumns.put({
      ...existing,
      id,
      syncId,
      name: trimmed,
      clinicId,
      updatedAt: now,
      pendingSync: true,
    })
    try {
      const { rememberChairName } = await import('@/utils/chairNamePreferences')
      rememberChairName(id, trimmed, clinicId)
      if (syncId !== id) rememberChairName(syncId, trimmed, clinicId)
    } catch {
      /* best-effort */
    }
    const pushed = await pushAgendaBestEffort(syncId)
    if (!pushed) {
      await db.scheduleColumns.update(id, { pendingSync: true, name: trimmed, syncId })
    }
  }

  /**
   * Solo las citas activas bloquean el borrado de una silla.
   * Los bloqueos de horario de esa silla se eliminan junto con ella.
   */
  const deleteColumn = async (id: string) => {
    const clinicId = getCurrentClinicId()
    if (!clinicId) throw new Error('Inicie sesión para gestionar sillas.')

    const appointmentsInColumn = await db.appointments
      .where('columnId')
      .equals(id)
      .filter((apt) => !apt.deletedAt)
      .count()
    if (appointmentsInColumn > 0) {
      throw new Error('No se puede eliminar una silla con citas programadas.')
    }

    const blocksInColumn = await db.scheduleBlocks
      .where('columnId')
      .equals(id)
      .filter((block) => !block.deletedAt)
      .toArray()

    const now = new Date().toISOString()
    await db.transaction('rw', db.scheduleBlocks, db.scheduleColumns, async () => {
      for (const block of blocksInColumn) {
        if (block.id == null) continue
        await db.scheduleBlocks.update(block.id, {
          deletedAt: now,
          updatedAt: now,
          clinicId,
          pendingSync: true,
          explicitDelete: true,
          syncId: block.syncId || generateId(),
        })
      }

      const existing = await db.scheduleColumns.get(id)
      if (existing) {
        await db.scheduleColumns.update(id, {
          deletedAt: now,
          updatedAt: now,
          clinicId,
          pendingSync: true,
          explicitDelete: true,
          syncId: existing.syncId || id,
        })
        try {
          const { forgetChairName } = await import('@/utils/chairNamePreferences')
          forgetChairName(id, clinicId)
          if (existing.syncId) forgetChairName(existing.syncId, clinicId)
        } catch {
          /* best-effort */
        }
      } else {
        await db.scheduleColumns.put({
          id,
          syncId: id,
          name: 'Silla recuperada',
          order: 9999,
          clinicId,
          createdAt: now,
          updatedAt: now,
          deletedAt: now,
          pendingSync: true,
          explicitDelete: true,
        })
      }
    })

    try {
      const { renderCitas, syncCitasToLocalStorage } = await import('@/utils/agendaStorage')
      await syncCitasToLocalStorage()
      renderCitas()
    } catch {
      /* best-effort */
    }
    await pushAgendaBestEffort()
  }

  const reorderColumn = async (id: string, direction: 'up' | 'down') => {
    const clinicId = getCurrentClinicId()
    if (!clinicId) throw new Error('Inicie sesión para gestionar sillas.')
    const all = (await db.scheduleColumns.orderBy('order').toArray()).filter(
      isActiveScheduleColumn,
    )
    const idx = all.findIndex((c) => c.id === id)
    if (idx < 0) return

    const swapIdx = direction === 'up' ? idx - 1 : idx + 1
    if (swapIdx < 0 || swapIdx >= all.length) return

    const current = all[idx]
    const swap = all[swapIdx]
    const now = new Date().toISOString()

    await db.transaction('rw', db.scheduleColumns, async () => {
      await db.scheduleColumns.update(current.id, {
        order: swap.order,
        updatedAt: now,
        clinicId,
        pendingSync: true,
      })
      await db.scheduleColumns.update(swap.id, {
        order: current.order,
        updatedAt: now,
        clinicId,
        pendingSync: true,
      })
    })
    await pushAgendaBestEffort()
  }

  return {
    columns: columns ?? [],
    isLoading: columns === undefined,
    addColumn,
    renameColumn,
    deleteColumn,
    reorderColumn,
  }
}

/**
 * Solo si Dexie no tiene ninguna silla: crea UNA columna placeholder.
 * No inventar Silla 2 / Consultorio 3 (antes se mezclaban con el pull real → 4 sillas).
 */
export async function seedDefaultColumns(): Promise<void> {
  const count = await db.scheduleColumns.count()
  if (count > 0) return

  const { DEFAULT_SCHEDULE_COLUMN_IDS } = await import('@/utils/healAgendaColumns')
  const clinicId = getCurrentClinicId() || undefined
  const now = new Date().toISOString()
  const id = DEFAULT_SCHEDULE_COLUMN_IDS[0]
  await db.scheduleColumns.add({
    id,
    syncId: id,
    name: 'Silla 1',
    order: 0,
    clinicId,
    createdAt: now,
    updatedAt: now,
    pendingSync: Boolean(clinicId),
  })
}
