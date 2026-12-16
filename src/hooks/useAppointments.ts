import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '@/db/database'
import { getCurrentClinicId } from '@/services/clinicalSyncState'
import type { Appointment, CreateAppointmentInput } from '@/types/appointment'
import { isActiveAppointment } from '@/types/appointment'
import { syncCitasToLocalStorage, tombstoneAppointment } from '@/utils/agendaStorage'
import { syncAppointmentPatientPhone } from '@/utils/syncAppointmentPatientPhone'

function appointmentDay(appointment: Appointment): string {
  return String(appointment.startTime || '').slice(0, 10)
}

function filterByDateRange(appointments: Appointment[], startDate: string, endDate: string) {
  return appointments.filter((apt) => {
    if (!isActiveAppointment(apt)) return false
    const day = appointmentDay(apt)
    if (!day) return false
    return day >= startDate && day <= endDate
  })
}

function filterBySingleDate(appointments: Appointment[], date: string) {
  return appointments.filter(
    (apt) => isActiveAppointment(apt) && appointmentDay(apt) === date,
  )
}

async function pushAgendaBestEffort(): Promise<void> {
  try {
    const { pushAgendaNow } = await import('@/services/clinicalSyncService')
    await pushAgendaNow({ writeEmergencyOnFailure: true })
  } catch (error) {
    console.warn('[agenda] pushAgendaNow falló:', error)
  }
}

async function mutateAppointment(id: number | string, patch: Partial<Appointment>) {
  const clinicId = getCurrentClinicId()
  if (!clinicId) throw new Error('Inicie sesión para modificar la agenda.')
  await db.appointments.update(id, {
    ...patch,
    clinicId,
    updatedAt: new Date().toISOString(),
  })
  await syncCitasToLocalStorage()
  await pushAgendaBestEffort()
}

function createAppointmentOps() {
  const createAppointment = async (input: CreateAppointmentInput) => {
    const clinicId = getCurrentClinicId()
    if (!clinicId) {
      throw new Error('Inicie sesión para crear citas. No se puede guardar la agenda sin clínica.')
    }
    const now = new Date().toISOString()
    await db.appointments.add({
      ...input,
      status: 'programada',
      clinicId,
      createdAt: now,
      updatedAt: now,
    })
    await syncCitasToLocalStorage()
    await pushAgendaBestEffort()
  }

  const updateAppointment = async (id: number | string, input: CreateAppointmentInput) => {
    const existing = await db.appointments.get(id)
    if (!existing) throw new Error('Cita no encontrada')
    const clinicId = getCurrentClinicId()
    if (!clinicId) throw new Error('Inicie sesión para modificar la agenda.')

    const rescheduled =
      String(existing.startTime || '') !== String(input.startTime || '') ||
      String(existing.endTime || '') !== String(input.endTime || '')

    await db.appointments.update(id, {
      ...input,
      status: existing.status,
      clinicId,
      updatedAt: new Date().toISOString(),
      // Al reasignar: limpia respuesta WhatsApp y timestamps de recordatorio.
      ...(rescheduled
        ? {
            confirmedByPatient: false,
            whatsappResponseStatus: null,
            whatsappResponseAt: null,
            reminder48hSentAt: null,
            reminder24hSentAt: null,
          }
        : {}),
    })
    await syncCitasToLocalStorage()
    await pushAgendaBestEffort()
  }

  const updateAppointmentStatus = async (id: number | string, status: Appointment['status']) => {
    await mutateAppointment(id, { status })
  }

  const updateAppointmentNotes = async (id: number | string, notes: string) => {
    await mutateAppointment(id, { notes: notes.trim() || undefined })
  }

  const updateAppointmentPatientPhone = async (
    appointment: Appointment,
    phone: string,
  ) => {
    await syncAppointmentPatientPhone(appointment, phone)
    await pushAgendaBestEffort()
  }

  const deleteAppointment = async (id: number | string) => {
    await tombstoneAppointment(id, { source: 'api_delete' })
    await syncCitasToLocalStorage()
    await pushAgendaBestEffort()
  }

  const restoreAppointment = async (id: number | string) => {
    const { restoreTombstonedAppointment } = await import('@/utils/agendaStorage')
    await restoreTombstonedAppointment(id)
    await syncCitasToLocalStorage()
    await pushAgendaBestEffort()
  }

  return {
    createAppointment,
    updateAppointment,
    updateAppointmentStatus,
    updateAppointmentNotes,
    updateAppointmentPatientPhone,
    deleteAppointment,
    restoreAppointment,
  }
}

export function useAppointments(date: string) {
  const appointments = useLiveQuery(async () => {
    const all = await db.appointments.orderBy('startTime').toArray()
    return filterBySingleDate(all, date)
  }, [date])

  const ops = createAppointmentOps()

  return {
    appointments: appointments ?? [],
    isLoading: appointments === undefined,
    ...ops,
  }
}

export function useAppointmentsRange(startDate: string, endDate: string) {
  const appointments = useLiveQuery(async () => {
    const all = await db.appointments.orderBy('startTime').toArray()
    return filterByDateRange(all, startDate, endDate)
  }, [startDate, endDate])

  const ops = createAppointmentOps()

  return {
    appointments: appointments ?? [],
    isLoading: appointments === undefined,
    ...ops,
  }
}
