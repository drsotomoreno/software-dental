import { useMemo } from 'react'
import type { MouseEvent } from 'react'
import {
  addDays,
  endOfMonth,
  format,
  isValid,
  parseISO,
  startOfMonth,
} from 'date-fns'
import { es } from 'date-fns/locale'
import type { Appointment, ScheduleColumn } from '@/types/appointment'
import type { ScheduleBlock } from '@/types/scheduleBlock'
import {
  generateTimeSlots,
  getAppointmentDisplayClasses,
  getAppointmentPosition,
  getProcedureLabel,
  isLunchHourSlot,
  SCHEDULER_END_HOUR,
  SCHEDULER_SLOT_MINUTES,
  SCHEDULER_START_HOUR,
} from '@/constants/procedures'
import { getBlockSegmentsForColumn, isDayFullyBlocked } from '@/utils/scheduleBlocks'
import {
  buildColumnIndexMap,
  getChairAbbreviation,
  getChairDisplayStyle,
} from '@/utils/scheduleColumnStyles'
import { usePatientPrecautionAlert } from '@/hooks/usePatientPrecautionAlert'

interface AgendaMonthViewProps {
  referenceDate: string
  columns: ScheduleColumn[]
  appointments: Appointment[]
  blocks: ScheduleBlock[]
  onDayClick: (date: string) => void
  onAppointmentClick?: (appointment: Appointment) => void
  onAppointmentContextMenu?: (event: MouseEvent, appointment: Appointment) => void
  onDayContextMenu?: (event: MouseEvent, date: string) => void
}

const SLOT_HEIGHT_PX = 28
const DAY_COLUMN_MIN_WIDTH_PX = 88
const totalSlots =
  ((SCHEDULER_END_HOUR - SCHEDULER_START_HOUR) * 60) / SCHEDULER_SLOT_MINUTES
const timelineHeight = totalSlots * SLOT_HEIGHT_PX

function buildMonthDays(referenceDate: string): string[] {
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

interface MonthGridAppointmentProps {
  appointment: Appointment
  columnName: string
  chairAbbrev: string
  onAppointmentClick?: (appointment: Appointment) => void
  onAppointmentContextMenu?: (event: MouseEvent, appointment: Appointment) => void
}

function MonthGridAppointment({
  appointment,
  columnName,
  chairAbbrev,
  onAppointmentClick,
  onAppointmentContextMenu,
}: MonthGridAppointmentProps) {
  const precautionAlert = usePatientPrecautionAlert(appointment.patientId)
  const hasPrecaution = precautionAlert?.active ?? false
  const isNoShow = appointment.status === 'no_asistio'
  const classes = getAppointmentDisplayClasses(appointment)
  const label = isNoShow ? 'Inasistencia' : getProcedureLabel(appointment.procedureType)
  const parsedStart = parseISO(String(appointment.startTime || ''))
  const time = isValid(parsedStart)
    ? format(parsedStart, 'HH:mm')
    : String(appointment.startTime || '').slice(11, 16) || '—'
  const position = getAppointmentPosition(appointment.startTime, appointment.endTime)

  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation()
        onAppointmentClick?.(appointment)
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onAppointmentContextMenu?.(event, appointment)
      }}
      className={`absolute inset-x-0.5 z-10 overflow-hidden rounded px-1 py-0.5 text-left text-[10px] font-medium shadow-sm ring-1 ring-black/5 ${
        hasPrecaution ? 'ring-2 ring-red-600' : ''
      } ${isNoShow ? 'line-through opacity-80' : ''} ${classes.bg100} ${classes.text700}`}
      style={{ top: position.top, height: position.height }}
      title={`${columnName} — ${appointment.patientName} — ${label} (${time})${
        hasPrecaution ? ' — Precaución clínica' : ''
      }`}
    >
      <span className="block truncate leading-tight">
        <span className="font-bold uppercase">{chairAbbrev}</span>{' '}
        {appointment.patientName}
      </span>
      <span className="block truncate text-[9px] opacity-80">{time}</span>
    </button>
  )
}

/**
 * Vista mensual — grilla tipo hoja (horas × días).
 * Cada día muestra todas las sillas/consultorios del usuario, en paralelo;
 * los bloques usan la duración real de la cita y los colores ya definidos.
 * Reversible: este archivo es el único cambio de presentación mensual.
 */
export function AgendaMonthView({
  referenceDate,
  columns,
  appointments,
  blocks,
  onDayClick,
  onAppointmentClick,
  onAppointmentContextMenu,
  onDayContextMenu,
}: AgendaMonthViewProps) {
  const timeSlots = useMemo(() => generateTimeSlots(), [])
  const monthDays = useMemo(() => buildMonthDays(referenceDate), [referenceDate])
  const columnIndexMap = useMemo(() => buildColumnIndexMap(columns), [columns])
  const today = format(new Date(), 'yyyy-MM-dd')
  const chairCount = Math.max(columns.length, 1)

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
      className="agenda-view agenda-view--month card overflow-hidden p-0 agenda-scheduler-root"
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
        </div>
      )}

      {columns.length === 0 ? (
        <div className="px-4 py-8 text-center text-sm text-slate-500">
          Configure al menos una silla en la vista diaria para ver la grilla mensual.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <div
            className="grid min-w-max"
            style={{
              gridTemplateColumns: `52px repeat(${monthDays.length * chairCount}, minmax(${DAY_COLUMN_MIN_WIDTH_PX}px, 1fr))`,
            }}
          >
            <div className="sticky left-0 z-30 border-b border-r border-slate-200 bg-slate-50 p-2" />

            {monthDays.map((day) => {
              const parsed = parseISO(`${day}T12:00:00`)
              const isToday = day === today
              const dayBlocked = isDayFullyBlocked(day, blocks)
              return (
                <button
                  key={`${day}-head`}
                  type="button"
                  onClick={() => onDayClick(day)}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    onDayContextMenu?.(event, day)
                  }}
                  className={`border-b border-r border-slate-200 px-1 py-2 text-center transition ${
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
                </button>
              )
            })}

            <div className="sticky left-0 z-30 border-b border-r border-slate-200 bg-slate-50 p-1" />
            {monthDays.map((day) =>
              columns.map((column, columnIndex) => {
                const style = getChairDisplayStyle(
                  columnIndexMap.get(column.id) ?? columnIndex,
                )
                return (
                  <div
                    key={`${day}-${column.id}-label`}
                    className={`border-b border-r border-slate-200 px-1 py-1 text-center text-[9px] font-semibold ${style.bg100} ${style.text700}`}
                    title={column.name}
                  >
                    <span className="line-clamp-2 leading-tight">
                      {getChairAbbreviation(column.name)}
                    </span>
                  </div>
                )
              }),
            )}

            <div className="sticky left-0 z-20 border-r border-slate-200 bg-white">
              {timeSlots.map((slot) => (
                <div
                  key={slot}
                  className={`flex items-start justify-end border-b border-slate-100 pr-1 text-[9px] text-slate-400 ${
                    isLunchHourSlot(slot) ? 'agenda-lunch-slot' : ''
                  }`}
                  style={{ height: SLOT_HEIGHT_PX }}
                >
                  {slot.endsWith(':00') ? slot : ''}
                </div>
              ))}
            </div>

            {monthDays.map((day) =>
              columns.map((column, columnIndex) => {
                const dayBlocked = isDayFullyBlocked(day, blocks)
                const dayColumnAppointments =
                  appointmentsByDayAndColumn.get(`${day}::${column.id}`) ?? []
                const segments = getBlockSegmentsForColumn(day, column.id, blocks)
                const chairStyle = getChairDisplayStyle(
                  columnIndexMap.get(column.id) ?? columnIndex,
                )

                return (
                  <div
                    key={`${day}-${column.id}-timeline`}
                    className={`relative border-r border-slate-200 ${
                      dayBlocked ? 'bg-black/80' : ''
                    }`}
                    style={{ height: timelineHeight }}
                    onClick={() => onDayClick(day)}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      onDayContextMenu?.(event, day)
                    }}
                    role="presentation"
                  >
                    {timeSlots.map((slot, slotIndex) => (
                      <div
                        key={slot}
                        className={`absolute w-full border-b border-slate-100 ${
                          isLunchHourSlot(slot) && !dayBlocked ? 'agenda-lunch-slot' : ''
                        }`}
                        style={{
                          top: `${(slotIndex / totalSlots) * 100}%`,
                          height: `${(1 / totalSlots) * 100}%`,
                        }}
                      />
                    ))}

                    {!dayBlocked &&
                      segments.map((segment) => (
                        <div
                          key={`${segment.block.id ?? segment.block.syncId ?? segment.top}-${segment.block.startTime ?? 'all'}`}
                          className="pointer-events-none absolute inset-x-0 z-[5] bg-black/85"
                          style={{ top: segment.top, height: segment.height }}
                          title={segment.block.reason || 'Horario bloqueado'}
                        />
                      ))}

                    {!dayBlocked &&
                      dayColumnAppointments.map((appointment) => (
                        <MonthGridAppointment
                          key={String(appointment.id ?? `${appointment.startTime}-${appointment.patientName}`)}
                          appointment={appointment}
                          columnName={column.name}
                          chairAbbrev={getChairAbbreviation(column.name)}
                          onAppointmentClick={onAppointmentClick}
                          onAppointmentContextMenu={onAppointmentContextMenu}
                        />
                      ))}

                    {dayBlocked && (
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                        <span className="rotate-180 text-[9px] font-semibold uppercase tracking-widest text-slate-300 [writing-mode:vertical-rl]">
                          Día bloqueado
                        </span>
                      </div>
                    )}

                    <div
                      className={`pointer-events-none absolute inset-x-0 top-0 h-0.5 ${chairStyle.dot500}`}
                      aria-hidden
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
        Grilla mensual (horas × días, todas las sillas). Clic en un día o casilla para abrir la
        agenda diaria.
      </p>
    </div>
  )
}
