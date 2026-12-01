import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '@/db/database'
import { getCurrentClinicId } from '@/services/clinicalSyncState'
import type { CreateScheduleBlockInput } from '@/types/scheduleBlock'
import { filterBlocksByDateRange } from '@/utils/scheduleBlocks'
import type { BlockRewrite } from '@/utils/agendaSlotSelection'
import { generateId } from '@/utils'

async function pushAgendaBestEffort(): Promise<void> {
  try {
    const { pushAgendaNow } = await import('@/services/clinicalSyncService')
    await pushAgendaNow({ writeEmergencyOnFailure: true })
  } catch (error) {
    console.warn('[agenda] pushAgendaNow (bloqueos) falló:', error)
  }
}

export function useScheduleBlocks(startDate: string, endDate: string) {
  const blocks = useLiveQuery(async () => {
    const all = await db.scheduleBlocks.orderBy('date').toArray()
    return filterBlocksByDateRange(all, startDate, endDate)
  }, [startDate, endDate])

  const createBlock = async (input: CreateScheduleBlockInput) => {
    const clinicId = getCurrentClinicId()
    if (!clinicId) throw new Error('Inicie sesión para bloquear horarios.')
    const now = new Date().toISOString()
    await db.scheduleBlocks.add({
      ...input,
      syncId: generateId(),
      clinicId,
      createdAt: now,
      updatedAt: now,
      pendingSync: true,
    })
    await pushAgendaBestEffort()
  }

  const deleteBlock = async (id: number | string) => {
    const clinicId = getCurrentClinicId()
    if (!clinicId) throw new Error('Inicie sesión para modificar bloqueos.')
    const now = new Date().toISOString()
    const existing = await db.scheduleBlocks.get(id)
    if (!existing) return
    await db.scheduleBlocks.update(id, {
      deletedAt: now,
      updatedAt: now,
      clinicId,
      pendingSync: true,
      explicitDelete: true,
      syncId: existing.syncId || generateId(),
    })
    await pushAgendaBestEffort()
  }

  const applyBlockRewrite = async ({ deleteIds, create }: BlockRewrite) => {
    const clinicId = getCurrentClinicId()
    if (!clinicId) throw new Error('Inicie sesión para modificar bloqueos.')
    const now = new Date().toISOString()
    await db.transaction('rw', db.scheduleBlocks, async () => {
      for (const id of deleteIds) {
        const existing = await db.scheduleBlocks.get(id)
        if (!existing) continue
        await db.scheduleBlocks.update(id, {
          deletedAt: now,
          updatedAt: now,
          clinicId,
          pendingSync: true,
          explicitDelete: true,
          syncId: existing.syncId || generateId(),
        })
      }
      if (create.length > 0) {
        await db.scheduleBlocks.bulkAdd(
          create.map((input) => ({
            ...input,
            syncId: generateId(),
            clinicId,
            createdAt: now,
            updatedAt: now,
            pendingSync: true,
          })),
        )
      }
    })
    await pushAgendaBestEffort()
  }

  return {
    blocks: blocks ?? [],
    isLoading: blocks === undefined,
    createBlock,
    deleteBlock,
    applyBlockRewrite,
  }
}
