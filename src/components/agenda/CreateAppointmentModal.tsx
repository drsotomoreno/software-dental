import { useState, useEffect, useRef, type FormEvent } from 'react'
import { format, parseISO } from 'date-fns'
import type { ProcedureType } from '@/constants/procedures'
import {
  PROCEDURE_TYPE_OPTIONS,
  PROCEDURE_TAILWIND_CLASSES,
  minutesToTime,
  timeToMinutes,
} from '@/constants/procedures'
import type { Appointment, CreateAppointmentInput, ScheduleColumn } from '@/types/appointment'
import {
  formatPatientFullName,
  getPatientRouteId,
  usePatientsList,
} from '@/hooks/usePatientsList'
import { PatientSearchInput } from './PatientSearchInput'
import { PhoneCountryInput } from '@/components/ui/PhoneCountryInput'
import { toStoredInternationalPhone } from '@/utils/phoneInternational'

export interface SlotSelection {
  columnId: string
  date: string
  startTime: string
  /** Fin del rango cuando la casilla cubre más de un intervalo. */
  endTime?: string
}

interface CreateAppointmentModalProps {
  isOpen: boolean
  selection: SlotSelection | null
  editingAppointment?: Appointment | null
  columns: ScheduleColumn[]
  /** Día visible en la agenda (yyyy-MM-dd). Prioridad sobre UTC al abrir sin slot. */
  agendaDate?: string
  onClose: () => void
  onSubmit: (data: CreateAppointmentInput) => Promise<void>
}

/** Fecha civil local del dispositivo (no UTC). */
function localTodayYmd(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function formatYmdEs(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  if (!y || !m || !d) return ymd
  return new Date(y, m - 1, d).toLocaleDateString('es-CO', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
}

function appointmentIdentityKey(
  editingAppointment: Appointment | null | undefined,
  selection: SlotSelection | null,
): string {
  if (editingAppointment?.id != null) return `edit:${String(editingAppointment.id)}`
  if (!selection) return 'new'
  return `slot:${selection.columnId}|${selection.date}|${selection.startTime}|${selection.endTime ?? ''}`
}

export function CreateAppointmentModal({
  isOpen,
  selection,
  editingAppointment = null,
  columns,
  agendaDate,
  onClose,
  onSubmit,
}: CreateAppointmentModalProps) {
  const { patients, isLoading: patientsLoading } = usePatientsList()
  const [patientQuery, setPatientQuery] = useState('')
  const [patientPhone, setPatientPhone] = useState('')
  const [patientId, setPatientId] = useState<string | undefined>()
  const [procedureType, setProcedureType] = useState<ProcedureType>('valoracion')
  const [startTime, setStartTime] = useState('09:00')
  const [endTime, setEndTime] = useState('09:30')
  const [columnId, setColumnId] = useState('')
  const [appointmentDate, setAppointmentDate] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  /** Evita que un refresh de `columns` (heal/liveQuery) borre el nombre manual a mitad del llenado. */
  const hydratedKeyRef = useRef<string>('')

  useEffect(() => {
    if (!isOpen) {
      hydratedKeyRef.current = ''
      return
    }

    const key = appointmentIdentityKey(editingAppointment, selection)
    // No depender de `columns`: un heal/liveQuery no debe borrar el nombre manual.
    if (hydratedKeyRef.current === key) return
    hydratedKeyRef.current = key

    if (editingAppointment) {
      setPatientQuery(editingAppointment.patientName)
      setPatientPhone(editingAppointment.patientPhone ?? '')
      setPatientId(editingAppointment.patientId)
      setProcedureType(editingAppointment.procedureType)
      setAppointmentDate(editingAppointment.startTime.slice(0, 10))
      setStartTime(format(parseISO(editingAppointment.startTime), 'HH:mm'))
      setEndTime(format(parseISO(editingAppointment.endTime), 'HH:mm'))
      setColumnId(editingAppointment.columnId)
      setNotes(editingAppointment.notes ?? '')
      setError('')
      return
    }

    setPatientQuery('')
    setPatientPhone('')
    setPatientId(undefined)
    setProcedureType('valoracion')
    // Prioridad: casilla clicada → día activo de la agenda → hoy local (nunca UTC).
    const defaultDate =
      selection?.date ||
      (agendaDate && /^\d{4}-\d{2}-\d{2}$/.test(agendaDate) ? agendaDate : '') ||
      localTodayYmd()
    setAppointmentDate(defaultDate)
    setStartTime(selection?.startTime ?? '09:00')
    const endMin = timeToMinutes(selection?.startTime ?? '09:00') + 30
    setEndTime(selection?.endTime ?? minutesToTime(endMin))
    setColumnId(selection?.columnId || columns[0]?.id || '')
    setNotes('')
    setError('')
    // `columns` solo se lee al abrir/cambiar slot; no va en deps a propósito.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver comentario arriba
  }, [isOpen, selection, editingAppointment, agendaDate])

  useEffect(() => {
    if (!isOpen) return
    // Solo rellena silla vacía; nunca toca nombre/teléfono (heal de columns).
    setColumnId((current) => {
      if (current) return current
      return selection?.columnId || columns[0]?.id || ''
    })
  }, [isOpen, selection?.columnId, columns])

  const handleSelectPatient = (patient: (typeof patients)[number]) => {
    setPatientId(getPatientRouteId(patient))
    setPatientQuery(formatPatientFullName(patient))
    setPatientPhone(patient.phone || '')
  }

  const handleClearPatient = () => {
    setPatientId(undefined)
  }

  const handleQueryChange = (query: string) => {
    setPatientQuery(query)
    if (!patientId) return
    const selected = patients.find((patient) => getPatientRouteId(patient) === patientId)
    if (!selected || formatPatientFullName(selected) !== query.trim()) {
      setPatientId(undefined)
    }
  }

  if (!isOpen) return null

  const selectedColor =
    PROCEDURE_TAILWIND_CLASSES[
      PROCEDURE_TYPE_OPTIONS.find((o) => o.value === procedureType)!.color
    ]

  const resolvedPatientName = patientQuery.trim()
  const isWalkInPatient = Boolean(resolvedPatientName) && !patientId
  const todayYmd = localTodayYmd()
  const dateDiffersFromToday =
    Boolean(appointmentDate) && appointmentDate !== todayYmd && !editingAppointment

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')

    if (!resolvedPatientName) {
      setError('Escriba el nombre del paciente (puede ser sin ficha registrada).')
      return
    }
    if (!patientPhone.trim()) {
      setError('El teléfono / WhatsApp es obligatorio.')
      return
    }
    if (!procedureType) {
      setError('Seleccione el tipo de procedimiento.')
      return
    }
    if (!columnId) {
      setError('Seleccione la silla o consultorio.')
      return
    }
    if (!appointmentDate) {
      setError('Indique la fecha de la cita.')
      return
    }
    if (!startTime) {
      setError('Indique la hora de inicio.')
      return
    }
    if (!endTime) {
      setError('Indique la hora de fin.')
      return
    }
    if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
      setError('La hora de fin debe ser posterior a la de inicio.')
      return
    }

    setSaving(true)
    try {
      await onSubmit({
        patientName: resolvedPatientName,
        patientPhone: toStoredInternationalPhone(patientPhone),
        // Walk-in: sin patientId. La agenda lo permite; la ficha clínica se crea aparte.
        ...(patientId ? { patientId } : {}),
        procedureType,
        startTime: `${appointmentDate}T${startTime}:00`,
        endTime: `${appointmentDate}T${endTime}:00`,
        columnId,
        notes: notes.trim() || undefined,
      })
      onClose()
    } catch (submitError) {
      setError(
        submitError instanceof Error && submitError.message.trim()
          ? submitError.message
          : 'Error al guardar la cita. Revise los datos e intente de nuevo.',
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
        <h3 className="mb-4 text-lg font-semibold text-slate-900">
          {editingAppointment ? 'Editar cita' : 'Nueva cita'}
        </h3>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {error && (
            <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
              {error}
            </div>
          )}

          <PatientSearchInput
            patients={patients}
            isLoading={patientsLoading}
            query={patientQuery}
            selectedPatientId={patientId}
            onQueryChange={handleQueryChange}
            onSelectPatient={handleSelectPatient}
            onClearPatient={handleClearPatient}
            allowManualEntry
          />

          {isWalkInPatient && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              Paciente sin ficha registrada. La cita se guardará con el nombre escrito; podrá
              vincular la historia después.
            </div>
          )}

          <div>
            <label className="label-field" htmlFor="appointment-patient-phone">
              Teléfono / WhatsApp *
            </label>
            <PhoneCountryInput
              id="appointment-patient-phone"
              value={patientPhone}
              onChange={setPatientPhone}
              required={false}
            />
            <p className="mt-1 text-xs text-slate-500">
              Se autocompleta al elegir un paciente registrado.
            </p>
          </div>

          <div>
            <label className="label-field">Tipo de procedimiento *</label>
            <select
              value={procedureType}
              onChange={(e) => setProcedureType(e.target.value as ProcedureType)}
              className={`input-field border-l-4 ${selectedColor.border500}`}
            >
              {PROCEDURE_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <div
              className={`mt-2 flex items-center gap-2 rounded-lg px-3 py-2 text-xs ${selectedColor.bg100} ${selectedColor.text700}`}
            >
              <span className={`h-3 w-3 rounded-full ${selectedColor.dot500}`} />
              Vista previa del color en agenda
            </div>
          </div>

          <div>
            <label className="label-field">Silla / Consultorio *</label>
            <select
              value={columnId}
              onChange={(e) => setColumnId(e.target.value)}
              className="input-field"
            >
              {columns.length === 0 ? (
                <option value="">No hay sillas disponibles</option>
              ) : (
                columns.map((col) => (
                  <option key={col.id} value={col.id}>
                    {col.name}
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="label-field" htmlFor="appointment-date">
              Fecha *
            </label>
            <input
              id="appointment-date"
              type="date"
              value={appointmentDate}
              onChange={(e) => setAppointmentDate(e.target.value)}
              className="input-field"
            />
            {dateDiffersFromToday && (
              <div
                className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950"
                role="status"
              >
                Esta cita queda en <strong>{formatYmdEs(appointmentDate)}</strong>, no en
                hoy ({formatYmdEs(todayYmd)}). Revise la fecha antes de guardar.
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label-field">Hora inicio *</label>
              <input
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="input-field"
              />
            </div>
            <div>
              <label className="label-field">Hora fin *</label>
              <input
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="input-field"
              />
            </div>
          </div>

          <div>
            <label className="label-field">Notas</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="input-field resize-y"
              placeholder="Observaciones..."
            />
          </div>

          <div className="flex gap-2 pt-2">
            <button type="submit" disabled={saving} className="btn-primary flex-1">
              {saving ? 'Guardando...' : editingAppointment ? 'Guardar cita' : 'Programar cita'}
            </button>
            <button type="button" onClick={onClose} className="btn-secondary">
              Cancelar
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
