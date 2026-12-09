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

/**
 * Destino de pegado: la selección visible (✓) manda sobre un foco anterior.
 * Evita crear la cita a las 08:00 cuando el usuario marcó las 16:00.
 */
export function resolveAgendaPasteTarget(input: {
  pasteFocus: AgendaSlotRef | null | undefined
  selectedKeys: ReadonlySet<string> | Iterable<string>
  parseSlotKey: (key: string) => AgendaSlotRef | null
  singleContiguousRange: (
    slots: AgendaSlotRef[],
  ) => { columnId: string; date: string; startTime: string; endTime?: string } | null
}): AgendaSlotRef | null {
  const keys =
    input.selectedKeys instanceof Set
      ? input.selectedKeys
      : new Set(input.selectedKeys)

  if (keys.size > 0) {
    if (keys.size === 1) {
      const only = input.parseSlotKey([...keys][0]!)
      if (only) return only
    }
    const slots: AgendaSlotRef[] = []
    for (const key of keys) {
      const slot = input.parseSlotKey(key)
      if (slot) slots.push(slot)
    }
    const range = input.singleContiguousRange(slots)
    if (range) {
      return {
        columnId: range.columnId,
        date: range.date,
        startTime: range.startTime,
      }
    }
  }

  return input.pasteFocus ?? null
}

export function buildWalkInFromPastedText(
  slot: AgendaSlotRef,
  rawText: string,
): CreateAppointmentInput | null {
  const patientName = cleanPastedAppointmentText(rawText)
  if (!patientName) return null

  const startMin = timeToMinutes(slot.startTime)
  if (!Number.isFinite(startMin)) return null
  const endTime = minutesToTime(startMin + SCHEDULER_SLOT_MINUTES)
  const startTime = String(slot.startTime || '').slice(0, 5)
  if (!/^\d{2}:\d{2}$/.test(startTime) || !/^\d{4}-\d{2}-\d{2}$/.test(slot.date)) {
    return null
  }

  return {
    patientName,
    procedureType: 'valoracion',
    startTime: `${slot.date}T${startTime}:00`,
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
