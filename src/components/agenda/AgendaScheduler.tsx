import {
  useMemo,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ClipboardEvent as ReactClipboardEvent,
  type FormEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import {
  addDays,
  addMonths,
  addWeeks,
  endOfMonth,
  endOfWeek,
  format,
  parseISO,
  startOfMonth,
  startOfWeek,
  subDays,
  subMonths,
  subWeeks,
} from 'date-fns'
import { es } from 'date-fns/locale'
import { AgendaDayView } from './AgendaDayView'
import { AgendaWeekView } from './AgendaWeekView'
import { AgendaMonthView, buildMonthDays } from './AgendaMonthView'
import { AgendaViewTabs, type AgendaViewMode } from './AgendaViewTabs'
import { AgendaPeriodNavigationFrame } from './AgendaPeriodNavigation'
import { CreateAppointmentModal, type SlotSelection } from './CreateAppointmentModal'
import { BlockSlotModal } from './BlockSlotModal'
import { DeletedAppointmentsModal } from './DeletedAppointmentsModal'
import { AgendaCitasList } from './AgendaCitasList'
import { AgendaContextMenu, type AgendaContextMenuItem } from './AgendaContextMenu'
import { AgendaSlotBulkBar } from './AgendaSlotBulkBar'
import { AgendaSlotActionDialog } from './AgendaSlotActionDialog'
import { AppointmentDetailPanel } from './AppointmentDetailPanel'
import { ColumnManager } from './ColumnManager'
import { ErrorBoundary } from '@/components/common/ErrorBoundary'
import { localCalendarDateYmd } from '@/utils/agendaLocalDate'
import { db } from '@/db/database'
import {
  AGENDA_REASIGNAR_EVENT,
  eliminarCita,
  renderCitas,
} from '@/utils/agendaStorage'
import {
  clearAgendaClipboard,
  copiarCitas,
  cortarCitas,
  hasAgendaClipboard,
  pegarCitasEn,
} from '@/utils/agendaClipboard'
import { noteTextForSlot, readSlotNotes, writeSlotNotes } from '@/utils/agendaSlotNotes'
import { toStoredInternationalPhone } from '@/utils/phoneInternational'
import { useAgendaClipboard } from '@/hooks/useAgendaClipboard'
import { useScheduleColumns } from '@/hooks/useScheduleColumns'
import { useAppointmentsRange } from '@/hooks/useAppointments'
import { useScheduleBlocks } from '@/hooks/useScheduleBlocks'
import { isActiveAppointment, isActiveScheduleColumn, type Appointment, type ScheduleColumn } from '@/types/appointment'
import { planMissingScheduleColumnIds } from '@/utils/agendaMergeRules'
import type { ScheduleBlock } from '@/types/scheduleBlock'
import { findBlockAtSlot, isDayFullyBlocked, isSlotBlocked } from '@/utils/scheduleBlocks'
import { generateTimeSlots, minutesToTime, timeToMinutes } from '@/constants/procedures'
import {
  appointmentsCoveringSlots,
  mergeBlockInputs,
  parseSlotKey,
  rewriteBlocksForSlotSelection,
  selectionForRightClick,
  selectionFromMouseGesture,
  selectionToBlockInputs,
  singleContiguousRange,
  SLOT_DRAG_THRESHOLD_PX,
  slotFromClientPoint,
  slotKey,
  type AgendaSlotRef,
} from '@/utils/agendaSlotSelection'
import {
  buildWalkInFromPastedText,
  cleanPastedAppointmentText,
  isEditablePasteTarget,
  resolveAgendaPasteTarget,
} from '@/utils/pasteAppointmentText'
import { markAppointmentNoShow } from '@/utils/appointmentNoShow'
import { useAuth } from '@/contexts/AuthContext'
import { getCurrentClinicId } from '@/services/clinicalSyncState'

async function ensureScheduleColumnPersisted(column: ScheduleColumn): Promise<void> {
  const existing = await db.scheduleColumns.get(column.id)
  if (existing && !existing.deletedAt) return
  const clinicId = getCurrentClinicId() || undefined
  const now = new Date().toISOString()
  await db.scheduleColumns.put({
    id: column.id,
    syncId: column.syncId || column.id,
    name: column.name,
    order: Number(column.order) || 0,
    clinicId,
    createdAt: column.createdAt || now,
    updatedAt: now,
    pendingSync: true,
  })
}

function ChairNameDialog({
  title,
  description,
  initialValue,
  confirmLabel,
  onClose,
  onConfirm,
}: {
  title: string
  description: string
  initialValue: string
  confirmLabel: string
  onClose: () => void
  onConfirm: (name: string) => Promise<void>
}) {
  const [value, setValue] = useState(initialValue)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const name = value.trim()
    if (!name) {
      setError('Escriba un nombre para continuar.')
      return
    }
    setSaving(true)
    setError('')
    try {
      await onConfirm(name)
      onClose()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'No se pudo guardar.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl" role="dialog" aria-label={title}>
        <h3 className="text-lg font-semibold text-slate-900">{title}</h3>
        <p className="mt-1 text-sm text-slate-600">{description}</p>
        <form onSubmit={(event) => void handleSubmit(event)} className="mt-4 space-y-3">
          <label className="label-field" htmlFor="chair-name-input">
            Nombre
          </label>
          <input
            id="chair-name-input"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder="Silla o consultorio..."
            className="input-field text-sm"
            autoFocus
          />
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2 pt-1">
            <button type="submit" disabled={saving} className="btn-primary flex-1">
              {saving ? 'Guardando...' : confirmLabel}
            </button>
            <button type="button" onClick={onClose} disabled={saving} className="btn-secondary">
              Cancelar
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export function AgendaScheduler() {
  const { user } = useAuth()
  const [currentDate, setCurrentDate] = useState(() => localCalendarDateYmd())
  const [activeView, setActiveView] = useState<AgendaViewMode>('day')
  const [modalOpen, setModalOpen] = useState(false)
  const [deletedModalOpen, setDeletedModalOpen] = useState(false)
  const [blockModalOpen, setBlockModalOpen] = useState(false)
  const [blockMode, setBlockMode] = useState(false)
  const [selectionMode, setSelectionMode] = useState(false)
  const [slotGestureActive, setSlotGestureActive] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set())
  const [bulkReason, setBulkReason] = useState('')
  const [bulkSaving, setBulkSaving] = useState(false)
  const [bulkError, setBulkError] = useState('')
  const [slotSelection, setSlotSelection] = useState<SlotSelection | null>(null)
  /** Casilla con foco de pegado (texto de Sheets → cita walk-in). */
  const [pasteFocusSlot, setPasteFocusSlot] = useState<AgendaSlotRef | null>(null)
  const pasteFocusSlotRef = useRef<AgendaSlotRef | null>(null)
  pasteFocusSlotRef.current = pasteFocusSlot
  const pasteCaptureRef = useRef<HTMLTextAreaElement | null>(null)
  const [pasteStatus, setPasteStatus] = useState('')
  const [blockSelection, setBlockSelection] = useState<SlotSelection | null>(null)
  const [blockModalType, setBlockModalType] = useState<'full_day' | 'time_range'>('time_range')
  const [selectedAppointment, setSelectedAppointment] = useState<Appointment | null>(null)
  const [selectedBlock, setSelectedBlock] = useState<ScheduleBlock | null>(null)
  const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null)
  const [renderKey, setRenderKey] = useState(0)
  const [contextMenu, setContextMenu] = useState<{
    x: number
    y: number
    items: AgendaContextMenuItem[]
  } | null>(null)
  const [columnHeaderMenu, setColumnHeaderMenu] = useState<{
    x: number
    y: number
    column: ScheduleColumn
  } | null>(null)
  const [chairNameEditor, setChairNameEditor] = useState<
    | { mode: 'rename'; column: ScheduleColumn }
    | { mode: 'add' }
    | null
  >(null)
  const [columnHeaderError, setColumnHeaderError] = useState('')
  const [slotAction, setSlotAction] = useState<
    | { kind: 'block'; slots: AgendaSlotRef[] }
    | { kind: 'note'; slots: AgendaSlotRef[]; initial: string }
    | null
  >(null)

  const { clipboard, hasClipboard } = useAgendaClipboard()

  const {
    columns,
    isLoading: columnsLoading,
    addColumn,
    renameColumn,
    deleteColumn,
    reorderColumn,
  } = useScheduleColumns()

  // Las sillas las define el usuario. Solo: pull → heal huérfanas → quitar seed fantasma
  // (Silla 1/2/Consultorio 3 intactos). Nunca renombrar Consultorio 1/2.
  useEffect(() => {
    if (columnsLoading) return
    void (async () => {
      try {
        if (columns.length === 0) {
          try {
            const { pullSlimClinicMetadata } = await import('@/services/clinicalSyncService')
            await pullSlimClinicMetadata()
          } catch {
            /* offline / sin sesión */
          }
          const activeCount = await db.scheduleColumns
            .filter((row) => !row.deletedAt)
            .count()
          // Placeholder mínimo solo si la clínica no tiene ninguna silla tras el pull.
          if (activeCount === 0) {
            const { seedDefaultColumns } = await import('@/hooks/useScheduleColumns')
            await seedDefaultColumns()
          }
        }
        const {
          healOrphanAgendaColumnIds,
          pruneUnusedDefaultSeedColumns,
        } = await import('@/utils/healAgendaColumns')
        await healOrphanAgendaColumnIds()
        const { applyRememberedChairNames } = await import('@/utils/chairNamePreferences')
        const restoredNames = await applyRememberedChairNames()
        const pruned = await pruneUnusedDefaultSeedColumns()
        if (pruned.pruned > 0 || restoredNames > 0) {
          try {
            const { pushAgendaNow } = await import('@/services/clinicalSyncService')
            await pushAgendaNow({ writeEmergencyOnFailure: true })
          } catch {
            /* best-effort */
          }
        }
      } catch (error) {
        console.warn('[agenda] seed/heal columnas:', error)
      }
    })()
  }, [columnsLoading, columns.length])

  const parsedDate = parseISO(`${currentDate}T12:00:00`)

  const dateRange = useMemo(() => {
    if (activeView === 'day') {
      return { start: currentDate, end: currentDate }
    }
    if (activeView === 'week') {
      const start = startOfWeek(parsedDate, { weekStartsOn: 1 })
      const end = endOfWeek(parsedDate, { weekStartsOn: 1 })
      return {
        start: format(start, 'yyyy-MM-dd'),
        end: format(end, 'yyyy-MM-dd'),
      }
    }
    const start = startOfMonth(parsedDate)
    const end = endOfMonth(parsedDate)
    return {
      start: format(start, 'yyyy-MM-dd'),
      end: format(end, 'yyyy-MM-dd'),
    }
  }, [activeView, currentDate, parsedDate])

  const weekDays = useMemo(() => {
    const start = startOfWeek(parsedDate, { weekStartsOn: 1 })
    return Array.from({ length: 7 }, (_, index) =>
      format(addDays(start, index), 'yyyy-MM-dd'),
    )
  }, [parsedDate])

  const {
    appointments,
    isLoading: appointmentsLoading,
    createAppointment,
    updateAppointment,
    updateAppointmentStatus,
    updateAppointmentNotes,
    updateAppointmentPatientPhone,
  } = useAppointmentsRange(dateRange.start, dateRange.end)

  const {
    blocks,
    isLoading: blocksLoading,
    createBlock,
    deleteBlock,
    applyBlockRewrite,
  } = useScheduleBlocks(dateRange.start, dateRange.end)

  const gridColumns = useMemo(() => {
    const active = columns.filter(isActiveScheduleColumn)
    const knownIds = new Set(active.map((column) => column.id))
    const missing = planMissingScheduleColumnIds(knownIds, [
      ...appointments.filter(isActiveAppointment).map((appointment) => appointment.columnId),
      ...blocks.filter((block) => !block.deletedAt).map((block) => block.columnId),
    ])
    if (missing.length === 0) return active
    const maxOrder = active.reduce((max, column) => Math.max(max, Number(column.order) || 0), -1)
    const now = new Date().toISOString()
    const recovered: ScheduleColumn[] = missing.map((id, index) => ({
      id,
      syncId: id,
      name: 'Silla recuperada',
      order: maxOrder + 1 + index,
      createdAt: now,
      updatedAt: now,
    }))
    return [...active, ...recovered]
  }, [columns, appointments, blocks])

  const defaultColumnId = gridColumns[0]?.id ?? ''

  const timeSlots = useMemo(() => generateTimeSlots(), [])
  const monthDays = useMemo(
    () => (activeView === 'month' ? buildMonthDays(currentDate) : []),
    [activeView, currentDate],
  )
  const slotAxes = useMemo(() => {
    if (activeView === 'week') {
      return weekDays.flatMap((day) =>
        gridColumns.map((column) => ({ date: day, columnId: column.id })),
      )
    }
    if (activeView === 'month') {
      return monthDays.flatMap((day) =>
        gridColumns.map((column) => ({ date: day, columnId: column.id })),
      )
    }
    return gridColumns.map((column) => ({ date: currentDate, columnId: column.id }))
  }, [activeView, weekDays, monthDays, gridColumns, currentDate])

  const selectedKeysRef = useRef(selectedKeys)
  selectedKeysRef.current = selectedKeys
  const selectionModeRef = useRef(selectionMode)
  selectionModeRef.current = selectionMode
  const anchorRef = useRef<AgendaSlotRef | null>(null)
  const timeSlotsRef = useRef(timeSlots)
  timeSlotsRef.current = timeSlots
  const slotAxesRef = useRef(slotAxes)
  slotAxesRef.current = slotAxes
  const gestureCleanupRef = useRef<(() => void) | null>(null)
  const suppressContextMenuRef = useRef(false)
  const menuOpenedRef = useRef(false)
  const appointmentsRef = useRef(appointments)
  appointmentsRef.current = appointments
  const blocksRef = useRef(blocks)
  blocksRef.current = blocks
  const columnsRef = useRef(gridColumns)
  columnsRef.current = gridColumns

  const openRescheduleModal = useCallback((appointment: Appointment) => {
    setEditingAppointment(appointment)
    setSelectedAppointment(null)
    setSlotSelection(null)
    setModalOpen(true)
  }, [])

  const handleDeleteAppointment = useCallback(
    async (appointment: Appointment) => {
      if (appointment.id == null) return
      const removed = await eliminarCita(appointment.id)
      if (removed) {
        if (selectedAppointment?.id === appointment.id) setSelectedAppointment(null)
        if (editingAppointment?.id === appointment.id) {
          setEditingAppointment(null)
          setModalOpen(false)
        }
        setRenderKey((key) => key + 1)
      }
    },
    [selectedAppointment?.id, editingAppointment?.id],
  )

  const handleRescheduleAppointment = useCallback(
    (appointment: Appointment) => {
      openRescheduleModal(appointment)
    },
    [openRescheduleModal],
  )

  const closeContextMenu = useCallback(() => setContextMenu(null), [])
  const closeColumnHeaderMenu = useCallback(() => setColumnHeaderMenu(null), [])

  const openSelectionMenuRef = useRef<
    (x: number, y: number, clicked: AgendaSlotRef, keys: string[]) => void
  >(() => {})

  openSelectionMenuRef.current = (x, y, clicked, keys) => {
    const slots = keys
      .map((key) => parseSlotKey(key))
      .filter((slot): slot is AgendaSlotRef => slot != null)
    const covered = appointmentsCoveringSlots(appointmentsRef.current, slots)
    const blockedCount = slots.filter((slot) =>
      isSlotBlocked(slot.date, slot.startTime, slot.columnId, blocksRef.current),
    ).length
    const columnIds = columnsRef.current.map((column) => column.id)
    const anchor = { date: clicked.date, startTime: clicked.startTime, columnId: clicked.columnId }
    const range = singleContiguousRange(slots)
    const dayAlreadyBlocked = Boolean(
      clicked.date &&
        isDayFullyBlocked(
          clicked.date,
          blocksRef.current,
          undefined,
          columnsRef.current.map((column) => column.id),
        ),
    )

    const items: AgendaContextMenuItem[] = [
      {
        id: 'new',
        label: 'Nueva cita',
        icon: '➕',
        onClick: () => {
          const target = range ?? clicked
          setPasteFocusSlot(target)
          setSlotSelection(target)
          setSelectedAppointment(null)
          setEditingAppointment(null)
          setModalOpen(true)
        },
      },
      {
        id: 'cut',
        label: 'Cortar',
        icon: '✂️',
        disabled: covered.length === 0,
        onClick: () => {
          void cortarCitas(covered, anchor).then((ok) => {
            if (ok) setSelectedAppointment(null)
          })
        },
      },
      {
        id: 'copy',
        label: 'Copiar',
        icon: '📋',
        disabled: covered.length === 0,
        onClick: () => copiarCitas(covered, anchor),
      },
      {
        id: 'paste',
        label: 'Pegar',
        icon: '📌',
        disabled: !hasAgendaClipboard(),
        onClick: () => {
          void pegarCitasEn(anchor, columnIds)
        },
      },
      {
        id: 'block',
        label: 'Bloquear hora',
        icon: '🚫',
        disabled: slots.length === 0,
        onClick: () => setSlotAction({ kind: 'block', slots }),
      },
      {
        id: 'block-day',
        label: 'Bloquear día',
        icon: '⬛',
        disabled: !clicked.date || dayAlreadyBlocked,
        onClick: () => openBlockDayModal(clicked.date),
      },
      {
        id: 'unblock',
        label: 'Desbloquear hora',
        icon: '🔓',
        disabled: blockedCount === 0,
        onClick: () => {
          void unblockSlots(slots)
        },
      },
      {
        id: 'note',
        label: 'Insertar nota',
        icon: '📝',
        disabled: slots.length === 0,
        onClick: () => {
          const initial =
            covered.length === 1
              ? covered[0].notes ?? ''
              : noteTextForSlot(readSlotNotes(), clicked)
          setSlotAction({ kind: 'note', slots, initial })
        },
      },
    ]

    if (covered.length > 0) {
      items.push({
        id: 'delete',
        label: covered.length > 1 ? 'Eliminar citas' : 'Eliminar cita',
        icon: '🗑️',
        danger: true,
        onClick: () => {
          for (const appointment of covered) void handleDeleteAppointment(appointment)
        },
      })
    }

    setContextMenu({ x, y, items })
  }

  const presentSelectionMenu = (x: number, y: number, slot: AgendaSlotRef) => {
    setColumnHeaderMenu(null)
    const keys = selectionForRightClick(slot, selectedKeysRef.current)
    const next = new Set(keys)
    selectedKeysRef.current = next
    setSelectedKeys(next)
    setSelectionMode(true)
    openSelectionMenuRef.current(x, y, slot, keys)
  }

  const handleAppointmentContextMenu = useCallback((event: MouseEvent, appointment: Appointment) => {
    if (menuOpenedRef.current || suppressContextMenuRef.current) {
      menuOpenedRef.current = false
      suppressContextMenuRef.current = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    presentSelectionMenu(event.clientX, event.clientY, {
      columnId: appointment.columnId,
      date: appointment.startTime.slice(0, 10),
      startTime: appointment.startTime.slice(11, 16),
    })
  }, [])

  const handleSlotContextMenu = useCallback((event: MouseEvent, selection: SlotSelection) => {
    event.preventDefault()
    event.stopPropagation()
    if (menuOpenedRef.current || suppressContextMenuRef.current) {
      menuOpenedRef.current = false
      suppressContextMenuRef.current = false
      return
    }
    presentSelectionMenu(event.clientX, event.clientY, selection)
  }, [])

  const handleColumnContextMenu = useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (menuOpenedRef.current || suppressContextMenuRef.current) {
      menuOpenedRef.current = false
      suppressContextMenuRef.current = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    const slot = slotFromClientPoint(event.clientX, event.clientY)
    if (!slot) return
    event.preventDefault()
    event.stopPropagation()
    presentSelectionMenu(event.clientX, event.clientY, slot)
  }, [])

  const handleColumnHeaderContextMenu = useCallback(
    (event: MouseEvent<HTMLDivElement>, column: ScheduleColumn) => {
      setContextMenu(null)
      setColumnHeaderError('')
      setColumnHeaderMenu({ x: event.clientX, y: event.clientY, column })
    },
    [],
  )

  const handleRenameChair = useCallback(
    async (column: ScheduleColumn, name: string) => {
      const trimmed = name.trim()
      if (!trimmed) return
      setColumnHeaderError('')
      await ensureScheduleColumnPersisted(column)
      await renameColumn(column.id, trimmed)
    },
    [renameColumn],
  )

  const handleAddChair = useCallback(
    async (name: string) => {
      const trimmed = name.trim()
      if (!trimmed) return
      setColumnHeaderError('')
      await addColumn(trimmed)
    },
    [addColumn],
  )

  const requestDeleteColumn = useCallback(
    async (column: Pick<ScheduleColumn, 'id' | 'name'>) => {
      setColumnHeaderError('')
      const appointmentsInColumn = await db.appointments
        .where('columnId')
        .equals(column.id)
        .filter((appointment) => !appointment.deletedAt)
        .count()
      if (appointmentsInColumn > 0) {
        setColumnHeaderError('No se puede eliminar una silla con citas programadas.')
        return
      }

      const blocksInColumn = await db.scheduleBlocks
        .where('columnId')
        .equals(column.id)
        .filter((block) => !block.deletedAt)
        .count()
      const confirmed = window.confirm(
        blocksInColumn > 0
          ? `¿Eliminar la silla «${column.name}»? También se quitarán ${blocksInColumn} bloqueo(s) de horario de esa silla.`
          : `¿Eliminar la silla «${column.name}»?`,
      )
      if (!confirmed) return
      await ensureScheduleColumnPersisted(column as ScheduleColumn)
      await deleteColumn(column.id)
    },
    [deleteColumn],
  )

  const handleDeleteChair = useCallback(
    async (column: ScheduleColumn) => {
      try {
        await requestDeleteColumn(column)
      } catch (error) {
        setColumnHeaderError(error instanceof Error ? error.message : 'Error al eliminar.')
      }
    },
    [requestDeleteColumn],
  )

  const columnHeaderMenuItems = useMemo<AgendaContextMenuItem[]>(() => {
    if (!columnHeaderMenu) return []
    const column = columnHeaderMenu.column
    return [
      {
        id: 'edit-chair-name',
        label: 'Editar nombre',
        onClick: () => setChairNameEditor({ mode: 'rename', column }),
      },
      {
        id: 'delete-chair',
        label: 'Eliminar silla',
        danger: true,
        onClick: () => void handleDeleteChair(column),
      },
      {
        id: 'add-chair',
        label: 'Agregar silla',
        onClick: () => setChairNameEditor({ mode: 'add' }),
      },
    ]
  }, [columnHeaderMenu, handleDeleteChair])

  const handleMonthDayContextMenu = useCallback(
    (event: MouseEvent, date: string) => {
      handleSlotContextMenu(event, {
        columnId: defaultColumnId,
        date,
        startTime: '09:00',
      })
    },
    [defaultColumnId, handleSlotContextMenu],
  )

  useEffect(() => {
    const onReasignar = async (event: Event) => {
      const id = (event as CustomEvent<{ id: string }>).detail?.id
      if (!id) return
      const record =
        (await db.appointments.get(id)) ?? (await db.appointments.get(Number(id)))
      if (record) openRescheduleModal(record)
    }

    const onRender = () => setRenderKey((k) => k + 1)

    window.addEventListener(AGENDA_REASIGNAR_EVENT, onReasignar)
    window.addEventListener('agenda:render-citas', onRender)
    return () => {
      window.removeEventListener(AGENDA_REASIGNAR_EVENT, onReasignar)
      window.removeEventListener('agenda:render-citas', onRender)
    }
  }, [openRescheduleModal])

  const handleModalClose = () => {
    setModalOpen(false)
    setEditingAppointment(null)
    setSlotSelection(null)
  }

  const handleAppointmentSubmit = async (data: Parameters<typeof createAppointment>[0]) => {
    if (editingAppointment?.id != null) {
      await updateAppointment(editingAppointment.id, data)
      setEditingAppointment(null)
      if (selectedAppointment?.id === editingAppointment.id) {
        setSelectedAppointment({ ...selectedAppointment, ...data })
      }
    } else {
      await createAppointment(data)
    }
    renderCitas()
  }

  const handleSlotClick = useCallback((selection: SlotSelection) => {
    const existingBlock = findBlockAtSlot(
      selection.date,
      selection.startTime,
      selection.columnId,
      blocks,
    )

    if (existingBlock) {
      setSelectedBlock(existingBlock)
      setSelectedAppointment(null)
      return
    }

    if (blockMode) {
      setBlockSelection(selection)
      setBlockModalType('time_range')
      setBlockModalOpen(true)
      return
    }

    setSlotSelection(selection)
    setSelectedAppointment(null)
    setEditingAppointment(null)
    setModalOpen(true)
  }, [blocks, blockMode])

  const openCreateModalForSlot = useCallback(
    (selection: SlotSelection) => {
      pasteFocusSlotRef.current = selection
      setPasteFocusSlot(selection)
      handleSlotClick(selection)
    },
    [handleSlotClick],
  )

  const focusPasteCapture = useCallback(() => {
    const node = pasteCaptureRef.current
    if (!node || modalOpen) return
    window.setTimeout(() => {
      node.focus({ preventScroll: true })
    }, 0)
  }, [modalOpen])

  const selectPasteFocusSlot = useCallback(
    (slot: AgendaSlotRef) => {
      pasteFocusSlotRef.current = slot
      setPasteFocusSlot(slot)
      setPasteStatus('Casilla lista: Ctrl+V (o Cmd+V) pega el texto de la hoja como cita.')
      focusPasteCapture()
    },
    [focusPasteCapture],
  )

  const createWalkInFromText = useCallback(
    async (slot: AgendaSlotRef, rawText: string) => {
      if (isSlotBlocked(slot.date, slot.startTime, slot.columnId, blocks)) {
        setPasteStatus('Ese horario está bloqueado; elija otra casilla.')
        return false
      }
      const input = buildWalkInFromPastedText(slot, rawText)
      if (!input) {
        setPasteStatus('Portapapeles vacío o sin texto usable.')
        return false
      }
      try {
        await createAppointment(input)
        renderCitas()
        selectPasteFocusSlot(slot)
        setPasteStatus(
          `Cita creada: ${input.patientName} · ${slot.date} ${slot.startTime}–${minutesToTime(timeToMinutes(slot.startTime) + 30)}`,
        )
        return true
      } catch (error) {
        const message =
          error instanceof Error && error.message.trim()
            ? error.message
            : 'No se pudo guardar la cita pegada.'
        setPasteStatus(message)
        console.warn('[agenda] pegar texto:', error)
        return false
      }
    },
    [blocks, createAppointment, selectPasteFocusSlot],
  )

  const resolvePasteTargetSlot = useCallback((): AgendaSlotRef | null => {
    // La casilla con ✓ (selectedKeys) manda; el foco previo no puede “ganar” a las 08:00.
    return resolveAgendaPasteTarget({
      pasteFocus: pasteFocusSlotRef.current,
      selectedKeys: selectedKeysRef.current,
      parseSlotKey,
      singleContiguousRange,
    })
  }, [])

  const handleSlotPasteText = useCallback(
    (selection: SlotSelection) => {
      selectPasteFocusSlot(selection)
      void (async () => {
        try {
          const raw = await navigator.clipboard.readText()
          await createWalkInFromText(selection, raw)
        } catch (error) {
          setPasteStatus(
            'No se pudo leer el portapapeles. Use Ctrl+V con la casilla seleccionada.',
          )
          console.warn('[agenda] No se pudo leer el portapapeles:', error)
          focusPasteCapture()
        }
      })()
    },
    [createWalkInFromText, focusPasteCapture, selectPasteFocusSlot],
  )

  const handlePasteCapture = useCallback(
    (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
      if (modalOpen || blockModalOpen || chairNameEditor || slotAction) return
      const slot = resolvePasteTargetSlot()
      if (!slot) return
      const raw =
        event.clipboardData.getData('text/plain') || event.clipboardData.getData('text') || ''
      if (!cleanPastedAppointmentText(raw)) return
      event.preventDefault()
      event.stopPropagation()
      void createWalkInFromText(slot, raw)
    },
    [
      modalOpen,
      blockModalOpen,
      chairNameEditor,
      slotAction,
      createWalkInFromText,
      resolvePasteTargetSlot,
    ],
  )

  const selectedSlots = useMemo(() => {
    const slots: AgendaSlotRef[] = []
    for (const key of selectedKeys) {
      const slot = parseSlotKey(key)
      if (slot && timeSlots.includes(slot.startTime)) slots.push(slot)
    }
    return slots
  }, [selectedKeys, timeSlots])

  const blockedSelectionCount = useMemo(
    () =>
      selectedSlots.filter((slot) =>
        isSlotBlocked(slot.date, slot.startTime, slot.columnId, blocks),
      ).length,
    [selectedSlots, blocks],
  )

  const contiguousRange = useMemo(
    () => singleContiguousRange(selectedSlots),
    [selectedSlots],
  )

  const selectionSummary = useMemo(() => {
    return selectionToBlockInputs(selectedSlots).map((input) => {
      const columnName = gridColumns.find((column) => column.id === input.columnId)?.name ?? 'Silla'
      const when = format(parseISO(`${input.date}T12:00:00`), "EEE d MMM", { locale: es })
      return `${when} · ${columnName} · ${input.startTime}–${input.endTime}`
    })
  }, [selectedSlots, gridColumns])

  const clearSlotSelection = useCallback(() => {
    setSelectedKeys(new Set())
    anchorRef.current = null
    setBulkError('')
  }, [])

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false)
    setBulkReason('')
    clearSlotSelection()
  }, [clearSlotSelection])

  const handleSlotPress = useCallback(
    (_event: MouseEvent<HTMLButtonElement>, slot: AgendaSlotRef) => {
      if (blockMode) {
        handleSlotClick(slot)
        return
      }
      setSelectedAppointment(null)
      setSelectedBlock(null)
      // En modo multi-selección también deja la casilla lista para Ctrl+V.
      if (selectionModeRef.current) {
        selectPasteFocusSlot(slot)
        return
      }
      const current = pasteFocusSlotRef.current
      const sameCell =
        current &&
        current.columnId === slot.columnId &&
        current.date === slot.date &&
        current.startTime === slot.startTime
      // 1.er clic: foco para Ctrl/Cmd+V. 2.º clic en la misma casilla: modal.
      if (sameCell) {
        openCreateModalForSlot(slot)
        return
      }
      selectPasteFocusSlot(slot)
    },
    [blockMode, handleSlotClick, openCreateModalForSlot, selectPasteFocusSlot],
  )

  const handleSlotDoubleClick = useCallback(
    (_event: MouseEvent<HTMLButtonElement>, slot: AgendaSlotRef) => {
      if (selectionModeRef.current) return
      openCreateModalForSlot(slot)
    },
    [openCreateModalForSlot],
  )

  useEffect(() => {
    if (modalOpen || blockModalOpen) return
    if (!pasteFocusSlot && selectedKeys.size === 0) return
    focusPasteCapture()
  }, [pasteFocusSlot, selectedKeys.size, modalOpen, blockModalOpen, focusPasteCapture])

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (blockModalOpen || chairNameEditor || slotAction) return
      // El textarea capturador maneja su propio onPaste (evita cita duplicada).
      if (
        event.target instanceof Element &&
        event.target.closest('[data-agenda-paste-capture]')
      ) {
        return
      }
      if (isEditablePasteTarget(event.target)) return
      const slot = resolvePasteTargetSlot()
      if (!slot) {
        if (!modalOpen) setPasteStatus('Haga clic en una casilla de la agenda y luego Ctrl+V.')
        return
      }
      const raw =
        event.clipboardData?.getData('text/plain') ||
        event.clipboardData?.getData('text') ||
        ''
      if (!cleanPastedAppointmentText(raw)) return
      event.preventDefault()
      if (modalOpen) return
      void createWalkInFromText(slot, raw)
    }

    // En botones/document el evento `paste` a veces no dispara; Ctrl/Cmd+V sí.
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      if (event.key.toLowerCase() !== 'v') return
      if (event.altKey || event.shiftKey) return
      if (blockModalOpen || chairNameEditor || slotAction) return
      if (modalOpen) return
      if (isEditablePasteTarget(event.target)) return
      const slot = resolvePasteTargetSlot()
      if (!slot) {
        setPasteStatus('Haga clic en una casilla de la agenda y luego Ctrl+V.')
        return
      }
      // Enfocar capturador para que el paste nativo traiga text/plain de Sheets.
      if (pasteCaptureRef.current) {
        pasteCaptureRef.current.focus({ preventScroll: true })
        return
      }
      event.preventDefault()
      void (async () => {
        try {
          const raw = await navigator.clipboard.readText()
          await createWalkInFromText(slot, raw)
        } catch (error) {
          setPasteStatus('Seleccione la casilla y use Ctrl+V de nuevo, o el botón Pegar.')
          console.warn('[agenda] Ctrl+V clipboard:', error)
        }
      })()
    }

    window.addEventListener('paste', onPaste)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [
    modalOpen,
    blockModalOpen,
    chairNameEditor,
    slotAction,
    createWalkInFromText,
    resolvePasteTargetSlot,
  ])

  const handleColumnPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 && event.button !== 2) return

    const origin = slotFromClientPoint(event.clientX, event.clientY)
    if (!origin) return

    gestureCleanupRef.current?.()

    const gesture = {
      pointerId: event.pointerId,
      button: event.button === 2 ? 'right' as const : 'left' as const,
      origin,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      base: new Set(selectedKeysRef.current),
    }
    anchorRef.current = origin

    const paint = (target: AgendaSlotRef, moved: boolean) => {
      const keys = selectionFromMouseGesture({
        button: gesture.button,
        moved,
        selectionMode: selectionModeRef.current || moved,
        origin: gesture.origin,
        target,
        selectedKeys: gesture.base,
        timeSlots: timeSlotsRef.current,
        axes: slotAxesRef.current,
      })
      if (!keys) return false
      const next = new Set(keys)
      selectedKeysRef.current = next
      setSelectedKeys(next)
      // Mantener destino de pegado alineado con la casilla marcada (✓).
      pasteFocusSlotRef.current = target
      setPasteFocusSlot(target)
      return true
    }

    const stopSelecting = () => {
      document.querySelector('.agenda-scheduler-root')?.classList.remove('agenda-selecting')
    }

    const suppressFollowingClick = () => {
      const stop = (clickEvent: Event) => {
        const target = clickEvent.target
        if (!(target instanceof Element)) return
        if (!target.closest('[data-agenda-column]')) return
        clickEvent.preventDefault()
        clickEvent.stopPropagation()
      }
      window.addEventListener('click', stop, true)
      window.addEventListener('auxclick', stop, true)
      window.setTimeout(() => {
        window.removeEventListener('click', stop, true)
        window.removeEventListener('auxclick', stop, true)
      }, 400)
    }

    const move = (pointerEvent: globalThis.PointerEvent) => {
      if (pointerEvent.pointerId !== gesture.pointerId) return
      const distance = Math.hypot(pointerEvent.clientX - gesture.startX, pointerEvent.clientY - gesture.startY)
      if (distance < SLOT_DRAG_THRESHOLD_PX) return
      if (!gesture.moved) setSlotGestureActive(true)
      gesture.moved = true
      if (gesture.button === 'right') suppressContextMenuRef.current = true
      document.querySelector('.agenda-scheduler-root')?.classList.add('agenda-selecting')
      const target = slotFromClientPoint(pointerEvent.clientX, pointerEvent.clientY)
      if (!target) return
      pointerEvent.preventDefault()
      paint(target, true)
    }

    const finish = (pointerEvent: globalThis.PointerEvent) => {
      if (pointerEvent.pointerId !== gesture.pointerId) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      gestureCleanupRef.current = null
      stopSelecting()
      setSlotGestureActive(false)

      if (gesture.button === 'right' && !gesture.moved) {
        const keys = selectionForRightClick(gesture.origin, selectedKeysRef.current)
        const next = new Set(keys)
        selectedKeysRef.current = next
        setSelectedKeys(next)
        setSelectionMode(true)
        menuOpenedRef.current = true
        openSelectionMenuRef.current(pointerEvent.clientX, pointerEvent.clientY, gesture.origin, keys)
        return
      }

      if (gesture.moved) {
        const target = slotFromClientPoint(pointerEvent.clientX, pointerEvent.clientY) ?? gesture.origin
        paint(target, true)
        setSelectionMode(true)
        suppressFollowingClick()
        return
      }

      const changed = paint(gesture.origin, false)
      if (changed) {
        setSelectionMode(true)
        suppressFollowingClick()
      }
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    gestureCleanupRef.current = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      stopSelecting()
    }

    if (event.button === 2) event.preventDefault()
  }, [])

  useEffect(() => () => gestureCleanupRef.current?.(), [])

  useEffect(() => {
    setSelectedKeys(new Set())
    anchorRef.current = null
    setPasteFocusSlot(null)
  }, [activeView, currentDate])

  const rewriteSlots = async (slots: AgendaSlotRef[], block: boolean, reason?: string) => {
    const columnIds = gridColumns.map((column) => column.id)
    const rewrite = rewriteBlocksForSlotSelection(blocks, slots, columnIds)
    await applyBlockRewrite(
      block
        ? {
            deleteIds: rewrite.deleteIds,
            create: mergeBlockInputs([
              ...rewrite.create,
              ...selectionToBlockInputs(slots, reason),
            ]),
          }
        : rewrite,
    )
    setSelectedBlock(null)
    clearSlotSelection()
  }

  const blockSlots = async (slots: AgendaSlotRef[], reason?: string) => {
    if (slots.length === 0) return
    setBulkSaving(true)
    setBulkError('')
    try {
      await rewriteSlots(slots, true, reason)
    } catch {
      setBulkError('No se pudo bloquear la selección.')
    } finally {
      setBulkSaving(false)
    }
  }

  const unblockSlots = async (slots: AgendaSlotRef[]) => {
    if (slots.length === 0) return
    setBulkSaving(true)
    setBulkError('')
    try {
      await rewriteSlots(slots, false)
    } catch {
      setBulkError('No se pudo desbloquear la selección.')
    } finally {
      setBulkSaving(false)
    }
  }

  const handleBulkBlock = async () => {
    await blockSlots(selectedSlots, bulkReason.trim() || undefined)
  }

  const handleBulkUnblock = async () => {
    if (blockedSelectionCount === 0) return
    await unblockSlots(selectedSlots)
  }

  const saveSlotNote = async (slots: AgendaSlotRef[], text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    const covered = appointmentsCoveringSlots(appointments, slots)
    if (covered.length === 1 && covered[0].id != null) {
      await updateAppointmentNotes(covered[0].id, trimmed)
    } else {
      for (const appointment of covered) {
        if (appointment.id == null) continue
        const previous = appointment.notes?.trim()
        const next = previous ? `${previous}\n${trimmed}` : trimmed
        await updateAppointmentNotes(appointment.id, next)
      }
    }
    writeSlotNotes(slots, trimmed)
    renderCitas()
  }

  const handleBulkCreateAppointment = () => {
    if (!contiguousRange) return
    setSlotSelection(contiguousRange)
    setSelectedAppointment(null)
    setEditingAppointment(null)
    setModalOpen(true)
    clearSlotSelection()
  }

  const handleViewChange = (view: AgendaViewMode) => {
    setActiveView(view)
  }

  const openBlockDayModal = useCallback(
    (date: string = currentDate) => {
      // columnId vacío: el modal full_day aplica a todas las sillas, no solo C1.
      setBlockSelection({
        columnId: '',
        date,
        startTime: '09:00',
      })
      setBlockModalType('full_day')
      setBlockModalOpen(true)
    },
    [currentDate],
  )

  const goPrevious = () => {
    if (activeView === 'day') {
      setCurrentDate(format(subDays(parsedDate, 1), 'yyyy-MM-dd'))
      return
    }
    if (activeView === 'week') {
      setCurrentDate(format(subWeeks(parsedDate, 1), 'yyyy-MM-dd'))
      return
    }
    setCurrentDate(format(subMonths(parsedDate, 1), 'yyyy-MM-dd'))
  }

  const goNext = () => {
    if (activeView === 'day') {
      setCurrentDate(format(addDays(parsedDate, 1), 'yyyy-MM-dd'))
      return
    }
    if (activeView === 'week') {
      setCurrentDate(format(addWeeks(parsedDate, 1), 'yyyy-MM-dd'))
      return
    }
    setCurrentDate(format(addMonths(parsedDate, 1), 'yyyy-MM-dd'))
  }

  const goToday = () => setCurrentDate(localCalendarDateYmd())

  const handleDayFromMonth = (date: string) => {
    setCurrentDate(date)
    setActiveView('day')
  }

  const periodLabel = useMemo(() => {
    if (activeView === 'day') {
      return format(parsedDate, "EEEE, d 'de' MMMM yyyy", { locale: es })
    }
    if (activeView === 'week') {
      const start = parseISO(`${weekDays[0]}T12:00:00`)
      const end = parseISO(`${weekDays[6]}T12:00:00`)
      return `${format(start, "d MMM", { locale: es })} – ${format(end, "d MMM yyyy", { locale: es })}`
    }
    return format(parsedDate, "MMMM yyyy", { locale: es })
  }, [activeView, parsedDate, weekDays])

  const isLoading = columnsLoading || appointmentsLoading || blocksLoading

  return (
    <div
      className="agenda-module space-y-4"
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest('.agenda-scheduler-root, #lista-citas')) return
        e.preventDefault()
      }}
    >
      <div className="card">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <AgendaViewTabs activeView={activeView} onChange={handleViewChange} />

          <div className="flex flex-wrap items-center gap-2">
            {activeView === 'day' && (
              <input
                type="date"
                value={currentDate}
                onChange={(e) => setCurrentDate(e.target.value)}
                className="input-field w-auto text-sm font-medium"
              />
            )}
            <button type="button" onClick={goToday} className="btn-secondary text-xs">
              Hoy
            </button>
            <button
              type="button"
              onClick={() => setDeletedModalOpen(true)}
              className="btn-secondary text-xs"
            >
              Citas eliminadas
            </button>
            <button
              type="button"
              aria-pressed={selectionMode}
              onClick={() => {
                if (selectionMode) exitSelectionMode()
                else setSelectionMode(true)
              }}
              className={`text-xs ${
                selectionMode
                  ? 'rounded-lg bg-dental-600 px-3 py-1.5 font-medium text-white'
                  : 'btn-secondary'
              }`}
            >
              {selectionMode ? 'Selección activa' : 'Seleccionar casillas'}
            </button>
            <button
              type="button"
              onClick={() => setBlockMode((prev) => !prev)}
              className={`text-xs ${
                blockMode
                  ? 'rounded-lg bg-black px-3 py-1.5 font-medium text-white'
                  : 'btn-secondary'
              }`}
            >
              {blockMode ? 'Modo bloqueo ON' : 'Bloquear horas'}
            </button>
            <button
              type="button"
              onClick={() => openBlockDayModal()}
              className="btn-secondary text-xs"
            >
              Bloquear día
            </button>
          </div>

          {activeView === 'day' && (
            <ColumnManager
              columns={columns}
              onAdd={addColumn}
              onRename={renameColumn}
              onDelete={async (id) => {
                const column = columns.find((entry) => entry.id === id) ?? {
                  id,
                  name: 'esta silla',
                }
                await requestDeleteColumn(column)
              }}
              onReorder={reorderColumn}
            />
          )}
        </div>
      </div>

      {hasClipboard && clipboard && (
        <div className="agenda-clipboard-banner card flex flex-wrap items-center justify-between gap-3 border-dental-200 bg-dental-50/80 py-2">
          <p className="text-sm text-dental-900">
            <span className="font-medium">
              {clipboard.mode === 'cut' ? '✂️ Cita cortada' : '📋 Cita copiada'}:
            </span>{' '}
            {clipboard.appointment.patientName}
            <span className="text-dental-700">
              {' '}
              — clic derecho en una casilla y elija Pegar
            </span>
          </p>
          <button
            type="button"
            onClick={() => clearAgendaClipboard()}
            className="btn-secondary text-xs"
          >
            Cancelar
          </button>
        </div>
      )}

      {/* Captura Ctrl/Cmd+V desde Sheets: el paste nativo no llega a botones de casilla. */}
      <textarea
        ref={pasteCaptureRef}
        data-agenda-paste-capture="true"
        className="sr-only"
        aria-label="Pegar texto de hoja de cálculo como cita"
        tabIndex={-1}
        value=""
        onChange={() => {}}
        onPaste={handlePasteCapture}
      />

      {pasteStatus && (
        <div
          className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
          role="status"
        >
          {pasteStatus}
        </div>
      )}

      {selectionMode && (
        <AgendaSlotBulkBar
          count={selectedSlots.length}
          summary={slotGestureActive ? [] : selectionSummary}
          blockedCount={slotGestureActive ? 0 : blockedSelectionCount}
          reason={bulkReason}
          saving={bulkSaving}
          error={slotGestureActive ? '' : bulkError}
          canCreateAppointment={!slotGestureActive && contiguousRange != null}
          onReasonChange={setBulkReason}
          onBlock={() => void handleBulkBlock()}
          onUnblock={() => void handleBulkUnblock()}
          onCreateAppointment={handleBulkCreateAppointment}
          onClear={clearSlotSelection}
          onExit={exitSelectionMode}
        />
      )}

      {columnHeaderError && (
        <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{columnHeaderError}</div>
      )}

      {isLoading ? (
        <div className="card text-center text-slate-500">Cargando agenda...</div>
      ) : (
        <AgendaPeriodNavigationFrame
          activeView={activeView}
          periodLabel={periodLabel}
          onPrevious={goPrevious}
          onNext={goNext}
        >
          <div key={renderKey} className="space-y-4">
            {activeView === 'day' && (
              <AgendaDayView
                date={currentDate}
                columns={gridColumns}
                appointments={appointments}
                blocks={blocks}
                blockMode={blockMode}
                onAppointmentClick={openRescheduleModal}
                onAppointmentContextMenu={handleAppointmentContextMenu}
                onSlotContextMenu={handleSlotContextMenu}
                onBlockClick={setSelectedBlock}
                selectionMode={selectionMode}
                selectedKeys={selectedKeys}
                pasteFocusKey={pasteFocusSlot ? slotKey(pasteFocusSlot) : null}
                onSlotPress={handleSlotPress}
                onSlotDoubleClick={handleSlotDoubleClick}
                onSlotPasteText={handleSlotPasteText}
                onColumnPointerDown={handleColumnPointerDown}
                onColumnContextMenu={handleColumnContextMenu}
                onColumnHeaderContextMenu={handleColumnHeaderContextMenu}
              />
            )}

            {activeView === 'week' &&
              (gridColumns.length === 0 ? (
                <div className="card text-center text-sm text-slate-500">
                  Configure al menos una silla en la vista diaria para crear citas desde la semana.
                </div>
              ) : (
                <AgendaWeekView
                  weekDays={weekDays}
                  columns={gridColumns}
                  appointments={appointments}
                  blocks={blocks}
                  blockMode={blockMode}
                  onAppointmentClick={openRescheduleModal}
                  onAppointmentContextMenu={handleAppointmentContextMenu}
                  onSlotContextMenu={handleSlotContextMenu}
                  onBlockClick={setSelectedBlock}
                  selectionMode={selectionMode}
                  selectedKeys={selectedKeys}
                  pasteFocusKey={pasteFocusSlot ? slotKey(pasteFocusSlot) : null}
                  onSlotPress={handleSlotPress}
                  onSlotDoubleClick={handleSlotDoubleClick}
                  onSlotPasteText={handleSlotPasteText}
                  onColumnPointerDown={handleColumnPointerDown}
                  onColumnContextMenu={handleColumnContextMenu}
                  onBlockDay={openBlockDayModal}
                />
              ))}

            {activeView === 'month' &&
              (gridColumns.length === 0 ? (
                <div className="card text-center text-sm text-slate-500">
                  Configure al menos una silla en la vista diaria para crear citas desde el mes.
                </div>
              ) : (
                <AgendaMonthView
                  referenceDate={currentDate}
                  columns={gridColumns}
                  appointments={appointments}
                  blocks={blocks}
                  blockMode={blockMode}
                  onDayClick={handleDayFromMonth}
                  onBlockDay={openBlockDayModal}
                  onAppointmentClick={openRescheduleModal}
                  onAppointmentContextMenu={handleAppointmentContextMenu}
                  onSlotContextMenu={handleSlotContextMenu}
                  onBlockClick={setSelectedBlock}
                  selectionMode={selectionMode}
                  selectedKeys={selectedKeys}
                  pasteFocusKey={pasteFocusSlot ? slotKey(pasteFocusSlot) : null}
                  onSlotPress={handleSlotPress}
                  onSlotDoubleClick={handleSlotDoubleClick}
                  onSlotPasteText={handleSlotPasteText}
                  onColumnPointerDown={handleColumnPointerDown}
                  onColumnContextMenu={handleColumnContextMenu}
                  onDayContextMenu={handleMonthDayContextMenu}
                />
              ))}

            <AgendaCitasList
              appointments={appointments}
              onDelete={handleDeleteAppointment}
              onReschedule={handleRescheduleAppointment}
              onContextMenu={handleAppointmentContextMenu}
              onAppointmentClick={openRescheduleModal}
            />
          </div>
        </AgendaPeriodNavigationFrame>
      )}

      {selectedBlock && (
        <div className="card border border-slate-900 bg-slate-50">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="font-semibold text-slate-900">Horario bloqueado</h3>
              <p className="text-sm text-slate-600">
                {selectedBlock.type === 'full_day'
                  ? `Día completo — ${selectedBlock.date}`
                  : `${selectedBlock.date} · ${selectedBlock.startTime} – ${selectedBlock.endTime}`}
              </p>
              <p className="mt-1 text-sm text-slate-500">
                {selectedBlock.columnId
                  ? `Silla específica`
                  : 'Todas las sillas / consultorios'}
              </p>
              {selectedBlock.reason && (
                <p className="mt-1 text-sm italic text-slate-600">{selectedBlock.reason}</p>
              )}
            </div>
            <div className="flex gap-2">
              {selectedBlock.id != null && (
                <button
                  type="button"
                  onClick={() =>
                    deleteBlock(selectedBlock.id!).then(() => setSelectedBlock(null))
                  }
                  className="rounded-lg bg-black px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-900"
                >
                  Desbloquear
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedBlock(null)}
                className="btn-secondary text-xs"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedAppointment && (
        <AppointmentDetailPanel
          appointment={selectedAppointment}
          columns={gridColumns}
          onClose={() => setSelectedAppointment(null)}
          onSaveNotes={async (notes) => {
            if (selectedAppointment.id == null) return
            await updateAppointmentNotes(selectedAppointment.id, notes)
            setSelectedAppointment({
              ...selectedAppointment,
              notes: notes.trim() || undefined,
            })
          }}
          onSavePhone={async (phone) => {
            if (selectedAppointment.id == null) {
              throw new Error('Cita sin identificador')
            }
            const result = await updateAppointmentPatientPhone(selectedAppointment, phone)
            setSelectedAppointment({
              ...selectedAppointment,
              patientPhone: toStoredInternationalPhone(phone),
            })
            setRenderKey((key) => key + 1)
            return result
          }}
          onMarkNoShow={async (additionalNote) => {
            if (!user || selectedAppointment.id == null) {
              throw new Error('Usuario no autenticado')
            }

            const result = await markAppointmentNoShow(selectedAppointment, {
              professionalName: `${user.firstName} ${user.lastName}`,
              professionalLicense: user.documentNumber ?? '',
              authorUserId: user.id,
              authorEmail: user.email,
              additionalNote,
            })

            if (!result.ok) {
              throw new Error(result.error ?? 'No se pudo marcar la inasistencia')
            }

            setSelectedAppointment({
              ...selectedAppointment,
              status: 'no_asistio',
            })
            setRenderKey((key) => key + 1)

            return {
              evolutionRecorded: result.evolutionRecorded,
              patientRouteId: result.patientRouteId,
            }
          }}
          onConfirm={
            selectedAppointment.status === 'programada' && selectedAppointment.id != null
              ? () =>
                  updateAppointmentStatus(selectedAppointment.id!, 'confirmada').then(() =>
                    setSelectedAppointment({ ...selectedAppointment, status: 'confirmada' }),
                  )
              : undefined
          }
        />
      )}

      {/* Montaje condicional: no consultar patients cifrados hasta abrir el modal. */}
      {modalOpen ? (
        <ErrorBoundary title="Error en el formulario de cita (la agenda sigue disponible)">
          <CreateAppointmentModal
            isOpen={modalOpen}
            selection={slotSelection}
            editingAppointment={editingAppointment}
            columns={gridColumns}
            agendaDate={currentDate}
            onClose={handleModalClose}
            onSubmit={handleAppointmentSubmit}
          />
        </ErrorBoundary>
      ) : null}

      <DeletedAppointmentsModal
        isOpen={deletedModalOpen}
        onClose={() => setDeletedModalOpen(false)}
        onRestored={() => setRenderKey((key) => key + 1)}
      />

      <BlockSlotModal
        isOpen={blockModalOpen}
        selection={blockSelection}
        columns={gridColumns}
        defaultDate={currentDate}
        defaultType={blockModalType}
        onClose={() => setBlockModalOpen(false)}
        onSubmit={createBlock}
      />

      {slotAction?.kind === 'block' && (
        <AgendaSlotActionDialog
          title="Bloquear hora"
          description="Las casillas seleccionadas quedan cerradas en la agenda."
          label="Motivo"
          placeholder="Reunión, mantenimiento, almuerzo..."
          confirmLabel="Bloquear"
          onClose={() => setSlotAction(null)}
          onConfirm={async (reason) => {
            await blockSlots(slotAction.slots, reason || undefined)
          }}
        />
      )}

      {slotAction?.kind === 'note' && (
        <AgendaSlotActionDialog
          title="Insertar nota"
          description="La nota queda en las casillas seleccionadas y en la cita, si ya existe."
          label="Nota"
          initialValue={slotAction.initial}
          placeholder="Indicación para este horario..."
          confirmLabel="Guardar nota"
          required
          onClose={() => setSlotAction(null)}
          onConfirm={async (text) => {
            await saveSlotNote(slotAction.slots, text)
          }}
        />
      )}

      {contextMenu && (
        <AgendaContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenu.items}
          onClose={closeContextMenu}
        />
      )}

      {columnHeaderMenu && (
        <AgendaContextMenu
          x={columnHeaderMenu.x}
          y={columnHeaderMenu.y}
          items={columnHeaderMenuItems}
          onClose={closeColumnHeaderMenu}
        />
      )}

      {chairNameEditor?.mode === 'rename' && (
        <ChairNameDialog
          title="Editar nombre"
          description={`Nombre visible de «${chairNameEditor.column.name}» en la agenda.`}
          initialValue={chairNameEditor.column.name}
          confirmLabel="Guardar"
          onClose={() => setChairNameEditor(null)}
          onConfirm={(name) => handleRenameChair(chairNameEditor.column, name)}
        />
      )}

      {chairNameEditor?.mode === 'add' && (
        <ChairNameDialog
          title="Agregar silla"
          description="La silla nueva queda al final de la agenda."
          initialValue=""
          confirmLabel="Agregar"
          onClose={() => setChairNameEditor(null)}
          onConfirm={handleAddChair}
        />
      )}
    </div>
  )
}
