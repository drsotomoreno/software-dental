import {
  minutesToTime,
  SCHEDULER_SLOT_MINUTES,
  timeToMinutes,
} from '@/constants/procedures'
import type { CreateAppointmentInput } from '@/types/appointment'
import type { AgendaSlotRef } from '@/utils/agendaSlotSelection'

/**
 * Texto de Google Sheets u otras tablas: tabulaciones y saltos → una sola línea.
 */
export function cleanPastedAppointmentText(raw: string): string {
  return String(raw ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function buildWalkInFromPastedText(
  slot: AgendaSlotRef,
  rawText: string,
): CreateAppointmentInput | null {
  const patientName = cleanPastedAppointmentText(rawText)
  if (!patientName) return null

  const startMin = timeToMinutes(slot.startTime)
  const endTime = minutesToTime(startMin + SCHEDULER_SLOT_MINUTES)

  return {
    patientName,
    procedureType: 'valoracion',
    startTime: `${slot.date}T${slot.startTime}:00`,
    endTime: `${slot.date}T${endTime}:00`,
    columnId: slot.columnId,
  }
}

/** True si el foco está en un campo donde el pegado nativo debe ganar. */
export function isEditablePasteTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  const el =
    target instanceof HTMLElement
      ? target
      : target.parentElement
  if (!el) return false
  // El capturador de la agenda debe recibir Ctrl+V / paste (no ceder al nativo).
  if (el.closest('[data-agenda-paste-capture]')) return false
  if (el.isContentEditable) return true
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return Boolean(el.closest('input, textarea, select, [contenteditable="true"]'))
}

/** Simula una celda de Google Sheets (tabs / varias columnas). */
export function simulateSpreadsheetCellText(
  columns: string[],
  options?: { withNewlines?: boolean },
): string {
  const line = columns.map((part) => String(part ?? '').trim()).filter(Boolean).join('\t')
  if (options?.withNewlines) return `${line}\n`
  return line
}
