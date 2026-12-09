import { useEffect, useMemo, useState } from 'react'
import type { MouseEvent, PointerEvent } from 'react'
import {
  addDays,
  endOfMonth,
  format,
  parseISO,
  startOfMonth,
} from 'date-fns'
import { es } from 'date-fns/locale'
import type { Appointment, ScheduleColumn } from '@/types/appointment'
import type { ScheduleBlock } from '@/types/scheduleBlock'
import type { SlotSelection } from './CreateAppointmentModal'
import {
  appointmentOverlapsSlot,
  generateTimeSlots,
  getAppointmentPosition,
  isLunchHourSlot,
  SCHEDULER_END_HOUR,
  SCHEDULER_SLOT_MINUTES,
  SCHEDULER_START_HOUR,
} from '@/constants/procedures'
import { SchedulerTimeGutterLabel } from './SchedulerTimeGutterLabel'
import {
  getBlockSegmentsForColumn,
  isDayFullyBlocked,
  isSlotBlocked,
} from '@/utils/scheduleBlocks'
import {
  buildColumnIndexMap,
  getChairAbbreviation,
  getChairDisplayStyle,
} from '@/utils/scheduleColumnStyles'
import { slotKey } from '@/utils/agendaSlotSelection'
import {
  AGENDA_SLOT_NOTES_EVENT,
  noteTextForSlot,
  readSlotNotes,
} from '@/utils/agendaSlotNotes'
import { SchedulerAppointmentCard } from './SchedulerAppointmentCard'
import { BlockedSlotOverlay } from './BlockedSlotOverlay'
import { AgendaSlotCell, AgendaSlotSelectionHighlight } from './AgendaSlotCell'
import { AgendaDayBlockAffordance } from './AgendaDayBlockAffordance'

interface AgendaMonthViewProps {
  referenceDate: string
  columns: ScheduleColumn[]
  appointments: Appointment[]
  blocks: ScheduleBlock[]
  blockMode?: boolean
  selectionMode?: boolean
  selectedKeys?: ReadonlySet<string>
  pasteFocusKey?: string | null
  onDayClick: (date: string) => void
  onBlockDay?: (date: string) => void
  onAppointmentClick?: (appointment: Appointment) => void
  onAppointmentContextMenu?: (event: MouseEvent, appointment: Appointment) => void
  onSlotContextMenu?: (event: MouseEvent, selection: SlotSelection) => void
  onBlockClick?: (block: ScheduleBlock) => void
  onSlotPress?: (event: MouseEvent<HTMLButtonElement>, selection: SlotSelection) => void
  onSlotDoubleClick?: (event: MouseEvent<HTMLButtonElement>, selection: SlotSelection) => void
  onSlotPasteText?: (selection: SlotSelection) => void
  onColumnPointerDown?: (event: PointerEvent<HTMLElement>) => void
  onColumnContextMenu?: (event: MouseEvent<HTMLDivElement>) => void
  onDayContextMenu?: (event: MouseEvent, date: string) => void
}

const SLOT_HEIGHT_PX = 32
const DAY_COLUMN_MIN_WIDTH_PX = 88
const totalSlots =
  ((SCHEDULER_END_HOUR - SCHEDULER_START_HOUR) * 60) / SCHEDULER_SLOT_MINUTES
const timelineHeight = totalSlots * SLOT_HEIGHT_PX

export function buildMonthDays(referenceDate: string): string[] {
  const anchor = parseISO(`${referenceDate}T12:00:00`)
  const monthStart = startOfMonth(anchor)
  const monthEnd = endOfMonth(anchor)
  const days: string[] = []
  let cursor = monthStart
  while (cursor <= monthEnd) {
    days.push(format(cursor, 'yyyy-MM-dd'))
    cursor = addDays(cursor, 1)
  }
  return days
}

/**
 * Vista mensual — grilla tipo hoja (horas × días × todas las sillas).
 * Misma interacción que día/semana: crear, editar, menú contextual, selección y bloqueos.
 */
export function AgendaMonthView({
  referenceDate,
  columns,
  appointments,
  blocks,
  blockMode = false,
  selectionMode = false,
  selectedKeys,
  pasteFocusKey = null,
  onDayClick,
  onBlockDay,
  onAppointmentClick,
  onAppointmentContextMenu,
  onSlotContextMenu,
  onBlockClick,
  onSlotPress,
  onSlotDoubleClick,
  onSlotPasteText,
  onColumnPointerDown,
  onColumnContextMenu,
  onDayContextMenu,
}: AgendaMonthViewProps) {
  const timeSlots = useMemo(() => generateTimeSlots(), [])
  const monthDays = useMemo(() => buildMonthDays(referenceDate), [referenceDate])
  const columnIndexMap = useMemo(() => buildColumnIndexMap(columns), [columns])
  const today = format(new Date(), 'yyyy-MM-dd')
  const chairCount = Math.max(columns.length, 1)
  const [slotNotes, setSlotNotes] = useState(() => readSlotNotes())

  useEffect(() => {
    const refresh = () => setSlotNotes(readSlotNotes())
    window.addEventListener(AGENDA_SLOT_NOTES_EVENT, refresh)
    return () => window.removeEventListener(AGENDA_SLOT_NOTES_EVENT, refresh)
  }, [])

  const appointmentsByDayAndColumn = useMemo(() => {
    const map = new Map<string, Appointment[]>()
    for (const day of monthDays) {
      for (const column of columns) {
        map.set(
          `${day}::${column.id}`,
          appointments.filter(
            (apt) => apt.startTime.startsWith(day) && apt.columnId === column.id,
          ),
        )
      }
    }
    return map
  }, [monthDays, columns, appointments])

  return (
    <div
      className={`agenda-view agenda-view--month card overflow-hidden p-0 agenda-scheduler-root ${
        selectionMode ? 'select-none' : ''
      }`}
      data-view="month"
      data-month-layout="sheet-grid"
      onContextMenu={(e) => e.preventDefault()}
    >
      {columns.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2">
          {columns.map((column, index) => {
            const style = getChairDisplayStyle(index)
            return (
              <span
                key={column.id}
                className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium ${style.bg100} ${style.text700}`}
                title={column.name}
              >
                <span className={`h-2 w-2 rounded-full ${style.dot500}`} />
                {column.name}
              </span>
            )
          })}
          {blockMode && !selectionMode && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">
              Modo bloqueo activo — clic en un horario para bloquear
            </span>
          )}
        </div>
      )}

      {columns.length === 0 ? (
        <div className="px-4 py-8 text-center text-sm text-slate-500">
          Configure al menos una silla en la vista diaria para usar la grilla mensual.
        </div>
      ) : (
        <div className={`overflow-x-auto ${selectionMode ? 'select-none' : ''}`}>
          <div
            className="grid min-w-max"
            style={{
              gridTemplateColumns: `88px repeat(${monthDays.length * chairCount}, minmax(${DAY_COLUMN_MIN_WIDTH_PX}px, 1fr))`,
            }}
          >
            <div className="sticky left-0 z-30 border-b border-r border-black bg-slate-50 p-2" />

            {monthDays.map((day) => {
              const parsed = parseISO(`${day}T12:00:00`)
              const isToday = day === today
              const dayBlocked = isDayFullyBlocked(
                day,
                blocks,
                undefined,
                columns.map((column) => column.id),
              )
              return (
                <AgendaDayBlockAffordance
                  key={`${day}-head`}
                  day={day}
                  dayBlocked={dayBlocked}
                  onOpenDay={() => onDayClick(day)}
                  onBlockDay={onBlockDay}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    onDayContextMenu?.(event, day)
                  }}
                  className={`border-b border-r border-black transition ${
                    dayBlocked
                      ? 'bg-black text-white hover:bg-slate-900'
                      : isToday
                        ? 'bg-dental-50 hover:bg-dental-100'
                        : 'bg-slate-50 hover:bg-dental-50/60'
                  }`}
                  style={{ gridColumn: `span ${chairCount}` }}
                  title={`Abrir agenda del ${format(parsed, "d 'de' MMMM", { locale: es })}`}
                >
                  <p
                    className={`text-[10px] font-medium uppercase ${
                      dayBlocked ? 'text-slate-300' : 'text-slate-500'
                    }`}
                  >
                    {format(parsed, 'EEE', { locale: es })}
                  </p>
                  <p
                    className={`text-sm font-semibold ${
                      dayBlocked
                        ? 'text-white'
                        : isToday
                          ? 'text-dental-700'
                          : 'text-slate-800'
                    }`}
                  >
                    {format(parsed, 'd')}
                  </p>
                  {dayBlocked && (
                    <p className="text-[9px] uppercase tracking-wide text-slate-400">Bloqueado</p>
                  )}
                </AgendaDayBlockAffordance>
              )
            })}

            <div className="sticky left-0 z-30 border-b border-r border-black bg-slate-50 p-1" />
            {monthDays.map((day) =>
              columns.map((column, columnIndex) => {
                const style = getChairDisplayStyle(
                  columnIndexMap.get(column.id) ?? columnIndex,
                )
                return (
                  <div
                    key={`${day}-${column.id}-label`}
                    className={`border-b border-r border-black px-1 py-1 text-center text-[9px] font-semibold ${style.bg100} ${style.text700}`}
                    title={column.name}
                  >
                    <span className="line-clamp-2 leading-tight">
                      {getChairAbbreviation(column.name)}
                    </span>
                  </div>
                )
              }),
            )}

            <div className="sticky left-0 z-20 border-r border-black bg-slate-50">
              {timeSlots.map((slot) => (
                <SchedulerTimeGutterLabel key={slot} slot={slot} heightPx={SLOT_HEIGHT_PX} />
              ))}
            </div>

            {monthDays.map((day) =>
              columns.map((column, columnIndex) => {
                const chairStyle = getChairDisplayStyle(
                  columnIndexMap.get(column.id) ?? columnIndex,
                )
                const dayColumnAppointments =
                  appointmentsByDayAndColumn.get(`${day}::${column.id}`) ?? []

                return (
                  <div
                    key={`${day}-${column.id}-timeline`}
                    data-agenda-column="true"
                    className="relative border-r border-black"
                    style={{ height: timelineHeight }}
                    onPointerDown={onColumnPointerDown}
                    onContextMenu={onColumnContextMenu}
                  >
                    {timeSlots.map((slot, slotIndex) => {
                      const blocked = isSlotBlocked(day, slot, column.id, blocks)
                      const selection = { columnId: column.id, date: day, startTime: slot }
                      const selected = selectedKeys?.has(slotKey(selection)) ?? false
                      const covered = dayColumnAppointments.some((appointment) =>
                        appointmentOverlapsSlot(
                          appointment.startTime,
                          appointment.endTime,
                          day,
                          slot,
                        ),
                      )
                      const lunch = isLunchHourSlot(slot) && !covered
                      const appointmentNote = dayColumnAppointments.find(
                        (appointment) =>
                          appointment.startTime.slice(11, 16) <= slot &&
                          appointment.endTime.slice(11, 16) > slot &&
                          appointment.notes?.trim(),
                      )?.notes
                      const note =
                        appointmentNote?.trim() || noteTextForSlot(slotNotes, selection)
                      const marker = slotKey(selection)
                      return (
                        <AgendaSlotCell
                          key={slot}
                          blocked={blocked}
                          blockMode={blockMode}
                          lunch={lunch}
                          covered={covered}
                          selected={selected}
                          pasteFocused={pasteFocusKey === marker}
                          selectionMode={selectionMode}
                          top={`${(slotIndex / totalSlots) * 100}%`}
                          height={`${(1 / totalSlots) * 100}%`}
                          slotMarker={marker}
                          note={note}
                          ariaLabel={
                            selectionMode
                              ? `Seleccionar ${day} ${column.name} a las ${slot}`
                              : blocked
                                ? `Horario bloqueado ${day} ${column.name} ${slot}`
                                : blockMode
                                  ? `Bloquear ${day} ${column.name} a las ${slot}`
                                  : `Seleccionar ${day} ${column.name} a las ${slot} (doble clic para nueva cita)`
                          }
                          onClick={(event) => onSlotPress?.(event, selection)}
                          onDoubleClick={(event) => onSlotDoubleClick?.(event, selection)}
                          onPasteText={
                            onSlotPasteText ? () => onSlotPasteText(selection) : undefined
                          }
                          onContextMenu={(event) => {
                            event.preventDefault()
                            event.stopPropagation()
                            onSlotContextMenu?.(event, selection)
                          }}
                        />
                      )
                    })}

                    <div className={selectionMode ? 'pointer-events-none' : undefined}>
                      <BlockedSlotOverlay
                        segments={getBlockSegmentsForColumn(day, column.id, blocks)}
                        onBlockClick={onBlockClick}
                      />
                    </div>

                    {dayColumnAppointments.map((apt) => {
                      const pos = getAppointmentPosition(apt.startTime, apt.endTime)
                      return (
                        <div
                          key={apt.id}
                          className="pointer-events-none absolute z-[15] w-full px-0.5"
                          style={{ top: pos.top, height: pos.height }}
                        >
                          <div
                            className={
                              selectionMode
                                ? 'pointer-events-none h-full'
                                : 'pointer-events-auto h-full'
                            }
                          >
                            <SchedulerAppointmentCard
                              appointment={apt}
                              chairStyle={chairStyle}
                              compact
                              onClick={onAppointmentClick}
                              onContextMenu={onAppointmentContextMenu}
                            />
                          </div>
                        </div>
                      )
                    })}

                    <AgendaSlotSelectionHighlight
                      timeSlots={timeSlots}
                      totalSlots={totalSlots}
                      selectedTimes={timeSlots.filter((slot) =>
                        selectedKeys?.has(
                          slotKey({ columnId: column.id, date: day, startTime: slot }),
                        ),
                      )}
                    />
                  </div>
                )
              }),
            )}
          </div>
        </div>
      )}

      <p className="border-t border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-500">
        {format(parseISO(`${referenceDate}T12:00:00`), 'MMMM yyyy', { locale: es })}
        {' — '}
        Clic en un horario vacío para agendar; clic en una cita para verla o editarla. El
        encabezado del día abre la agenda diaria.
      </p>
    </div>
  )
}
