import { useEffect, useMemo, useState, type MouseEvent } from 'react'
import { format, isValid, parseISO } from 'date-fns'
import { es } from 'date-fns/locale'
import type { Appointment } from '@/types/appointment'
import { getAppointmentDisplayClasses, getProcedureLabel } from '@/constants/procedures'
import { ClinicalPrecautionAlertBanner } from '@/components/clinical/ClinicalPrecautionAlertBanner'
import { usePatientPrecautionAlert } from '@/hooks/usePatientPrecautionAlert'
import {
  fetchWhatsappAppointmentStatuses,
  type WhatsappAppointmentStatusItem,
} from '@/services/whatsappApiService'
import { WhatsAppReminderButton } from './WhatsAppReminderButton'

type WhatsappBadgeKind = 'confirmed' | 'reschedule_requested' | 'reminder_sent' | null

function resolveWhatsappBadge(
  apt: Appointment,
  remote?: WhatsappAppointmentStatusItem | null,
): WhatsappBadgeKind {
  const status = String(
    remote?.whatsappResponseStatus || apt.whatsappResponseStatus || '',
  )
    .trim()
    .toLowerCase()
  if (status === 'reschedule_requested') return 'reschedule_requested'
  if (
    status === 'confirmed' ||
    remote?.confirmedByPatient === true ||
    apt.confirmedByPatient === true
  ) {
    return 'confirmed'
  }
  const reminderSent = Boolean(
    remote?.reminder24hSentAt ||
      remote?.reminder48hSentAt ||
      apt.reminder24hSentAt ||
      apt.reminder48hSentAt,
  )
  return reminderSent ? 'reminder_sent' : null
}

function WhatsappResponseBadge({ kind }: { kind: WhatsappBadgeKind }) {
  if (!kind) return null
  if (kind === 'confirmed') {
    return (
      <span className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-200">
        ✓ Confirmada
      </span>
    )
  }
  if (kind === 'reschedule_requested') {
    return (
      <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-300">
        ↻ Pidió reagendar
      </span>
    )
  }
  return (
    <span className="inline-flex items-center rounded-full bg-slate-200/90 px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-300">
      Recordatorio enviado
    </span>
  )
}

interface AgendaCitaListItemProps {
  apt: Appointment
  index: number
  whatsappStatus?: WhatsappAppointmentStatusItem | null
  onDelete: (appointment: Appointment) => void
  onReschedule: (appointment: Appointment) => void
  onContextMenu?: (event: MouseEvent, appointment: Appointment) => void
  onAppointmentClick?: (appointment: Appointment) => void
}

function AgendaCitaListItem({
  apt,
  index,
  whatsappStatus,
  onDelete,
  onReschedule,
  onContextMenu,
  onAppointmentClick,
}: AgendaCitaListItemProps) {
  const procedure = getProcedureLabel(apt.procedureType)
  const start = parseISO(String(apt.startTime || ''))
  const end = parseISO(String(apt.endTime || ''))
  const when = isValid(start)
    ? `${format(start, "EEE d MMM yyyy · HH:mm", { locale: es })}${isValid(end) ? ` – ${format(end, 'HH:mm')}` : ''}`
    : String(apt.startTime || 'Horario sin fecha')
  const isNoShow = apt.status === 'no_asistio'
  const noShowClasses = isNoShow ? getAppointmentDisplayClasses(apt) : null
  const precautionAlert = usePatientPrecautionAlert(apt.patientId)
  const hasPrecaution = precautionAlert?.active ?? false
  const badge = resolveWhatsappBadge(apt, whatsappStatus)
  const needsRescheduleHighlight = badge === 'reschedule_requested'

  return (
    <li
      data-cita-id={apt.id}
      data-cita-index={index}
      data-whatsapp-response={badge || undefined}
      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2 ${
        isNoShow
          ? `${noShowClasses!.bg100} ${noShowClasses!.border500} border-l-4 text-white`
          : needsRescheduleHighlight
            ? 'border-amber-400 bg-amber-50/90 ring-1 ring-amber-300'
            : hasPrecaution
              ? 'border-red-300 bg-red-50/80 ring-1 ring-red-500'
              : 'border-slate-200 bg-slate-50/80'
      } ${
        onAppointmentClick
          ? `cursor-pointer transition ${
              isNoShow ? 'hover:brightness-110' : 'hover:border-dental-200 hover:bg-dental-50/50'
            }`
          : ''
      }`}
      onClick={() => onAppointmentClick?.(apt)}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onContextMenu?.(e, apt)
      }}
    >
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className={`font-medium ${isNoShow ? 'text-white line-through' : 'text-slate-800'}`}>
            {apt.patientName}
          </p>
          {!isNoShow && <WhatsappResponseBadge kind={badge} />}
        </div>
        <p className={`text-sm ${isNoShow ? 'text-red-100' : 'text-slate-600'}`}>
          {when}
        </p>
        <p className={`text-xs ${isNoShow ? 'text-red-100' : 'text-slate-500'}`}>
          {isNoShow ? 'Inasistencia' : procedure}
        </p>
        {apt.patientPhone && (
          <p className={`text-xs ${isNoShow ? 'text-red-100' : 'text-slate-600'}`}>
            📞 {apt.patientPhone}
          </p>
        )}
        {hasPrecaution && precautionAlert && (
          <ClinicalPrecautionAlertBanner alert={precautionAlert} compact />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
        {apt.patientPhone && <WhatsAppReminderButton appointment={apt} size="md" />}
        <button
          type="button"
          onClick={() => onReschedule(apt)}
          className={
            needsRescheduleHighlight
              ? 'agenda-btn-reasignar agenda-btn-reasignar--urgent rounded-md px-2.5 py-1 text-xs font-semibold'
              : 'agenda-btn-reasignar rounded-md px-2.5 py-1 text-xs font-medium'
          }
          title={
            needsRescheduleHighlight
              ? 'El paciente pidió reagendar por WhatsApp'
              : 'Reasignar cita'
          }
        >
          Reasignar
        </button>
        <button
          type="button"
          onClick={() => onDelete(apt)}
          className="agenda-btn-eliminar rounded-md px-2.5 py-1 text-xs font-medium"
        >
          Eliminar
        </button>
      </div>
    </li>
  )
}

interface AgendaCitasListProps {
  appointments: Appointment[]
  onDelete: (appointment: Appointment) => void
  onReschedule: (appointment: Appointment) => void
  onContextMenu?: (event: MouseEvent, appointment: Appointment) => void
  onAppointmentClick?: (appointment: Appointment) => void
}

/** Lista de citas — equivalente a renderCitas() en app.js */
export function AgendaCitasList({
  appointments,
  onDelete,
  onReschedule,
  onContextMenu,
  onAppointmentClick,
}: AgendaCitasListProps) {
  const [statusBySyncId, setStatusBySyncId] = useState<
    Record<string, WhatsappAppointmentStatusItem>
  >({})

  const sorted = useMemo(
    () => [...appointments].sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [appointments],
  )

  const syncKey = useMemo(
    () =>
      sorted
        .map((a) => a.syncId || '')
        .filter(Boolean)
        .join('|'),
    [sorted],
  )

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const items = await fetchWhatsappAppointmentStatuses()
      if (cancelled) return
      const map: Record<string, WhatsappAppointmentStatusItem> = {}
      for (const item of items) {
        const id = String(item.syncId || '').trim()
        if (id) map[id] = item
      }
      setStatusBySyncId(map)
    })()
    return () => {
      cancelled = true
    }
  }, [syncKey])

  if (sorted.length === 0) {
    return (
      <div
        id="lista-citas"
        className="card agenda-scheduler-root text-center text-sm text-slate-500"
        onContextMenu={(e) => e.preventDefault()}
      >
        No hay citas programadas en este período.
      </div>
    )
  }

  return (
    <section
      id="lista-citas"
      className="card agenda-scheduler-root"
      onContextMenu={(e) => e.preventDefault()}
    >
      <h3 className="mb-3 text-base font-semibold text-slate-800">
        Citas programadas ({sorted.length})
      </h3>
      <ul className="space-y-2">
        {sorted.map((apt, index) => (
          <AgendaCitaListItem
            key={apt.id ?? `${apt.startTime}-${index}`}
            apt={apt}
            index={index}
            whatsappStatus={apt.syncId ? statusBySyncId[apt.syncId] : null}
            onDelete={onDelete}
            onReschedule={onReschedule}
            onContextMenu={onContextMenu}
            onAppointmentClick={onAppointmentClick}
          />
        ))}
      </ul>
    </section>
  )
}
