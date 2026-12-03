import type { MouseEvent } from 'react'
import type { Appointment } from '@/types/appointment'
import {
  getAppointmentDisplayClasses,
  getProcedureLabel,
} from '@/constants/procedures'
import { usePatientPrecautionAlert } from '@/hooks/usePatientPrecautionAlert'
import { getChairDisplayStyle } from '@/utils/scheduleColumnStyles'
import { format, isValid, parseISO } from 'date-fns'

interface SchedulerAppointmentCardProps {
  appointment: Appointment
  /** Aro de color por silla (sin texto; la columna del grid ya identifica la silla). */
  chairStyle?: ReturnType<typeof getChairDisplayStyle>
  compact?: boolean
  onClick?: (appointment: Appointment) => void
  onContextMenu?: (event: MouseEvent, appointment: Appointment) => void
}

export function SchedulerAppointmentCard({
  appointment,
  chairStyle,
  compact = false,
  onClick,
  onContextMenu,
}: SchedulerAppointmentCardProps) {
  const isNoShow = appointment.status === 'no_asistio'
  const classes = getAppointmentDisplayClasses(appointment)
  const label = isNoShow ? 'Inasistencia' : getProcedureLabel(appointment.procedureType)
  const startDate = parseISO(String(appointment.startTime || ''))
  const endDate = parseISO(String(appointment.endTime || ''))
  const start = isValid(startDate) ? format(startDate, 'HH:mm') : String(appointment.startTime || '').slice(11, 16) || '—'
  const end = isValid(endDate) ? format(endDate, 'HH:mm') : String(appointment.endTime || '').slice(11, 16) || '—'
  const precautionAlert = usePatientPrecautionAlert(appointment.patientId)
  const hasPrecaution = precautionAlert?.active ?? false

  return (
    <div
      className={`relative flex h-full w-full flex-col overflow-hidden rounded-md border-l-4 shadow-sm ${classes.bg100} ${classes.border500} ${
        isNoShow ? 'ring-1 ring-red-800' : chairStyle ? `ring-1 ${chairStyle.ring}` : ''
      } ${hasPrecaution ? 'ring-2 ring-red-600' : ''}`}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onContextMenu?.(e, appointment)
      }}
    >
      {hasPrecaution && (
        <div
          className="absolute right-1 top-1 z-10 rounded bg-red-600 px-1 py-0.5 text-[8px] font-bold uppercase tracking-wide text-white"
          title="Precaución clínica"
        >
          !
        </div>
      )}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onClick?.(appointment)
        }}
        className="min-h-0 flex-1 px-2 py-1 pr-2 text-left transition hover:brightness-95"
      >
        <p className={`truncate text-xs font-semibold ${classes.text700} ${
          isNoShow ? 'line-through opacity-95' : ''
        }`}>
          {appointment.patientName}
        </p>
        {!compact && (
          <p className={`truncate text-[10px] ${isNoShow ? 'text-red-100' : `${classes.text700} opacity-80`}`}>
            {label}
          </p>
        )}
        <p
          className={`mt-0.5 inline-flex max-w-full truncate rounded px-1.5 py-0.5 text-[12px] font-semibold tabular-nums tracking-tight ${
            isNoShow
              ? 'bg-red-950/40 text-red-50'
              : 'bg-slate-900/10 text-slate-800'
          }`}
        >
          {start} – {end}
        </p>
        {!compact && hasPrecaution && (
          <p className="truncate text-[10px] font-semibold text-red-700">Precaución clínica</p>
        )}
        {!compact && appointment.patientPhone && (
          <p className={`truncate text-[10px] ${isNoShow ? 'text-red-100' : 'text-slate-600'}`}>
            📞 {appointment.patientPhone}
          </p>
        )}
      </button>
    </div>
  )
}
