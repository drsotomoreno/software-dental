/**
 * Fecha civil para la agenda: siempre calendario local del dispositivo.
 * Nunca usar `toISOString().slice(0, 10)` (UTC) — tras ~19:00 Bogotá desplaza el día.
 */

export function localCalendarDateYmd(d: Date = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function isValidYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '').trim())
}

/** Preferencia: casilla → día activo agenda → hoy local. */
export function resolveAppointmentFormDate(options: {
  selectionDate?: string | null
  agendaDate?: string | null
  now?: Date
}): string {
  const fromSelection = String(options.selectionDate || '').trim()
  if (isValidYmd(fromSelection)) return fromSelection
  const fromAgenda = String(options.agendaDate || '').trim()
  if (isValidYmd(fromAgenda)) return fromAgenda
  return localCalendarDateYmd(options.now ?? new Date())
}

export function formatYmdEs(ymd: string): string {
  const [y, m, d] = String(ymd || '')
    .split('-')
    .map(Number)
  if (!y || !m || !d) return ymd
  return new Date(y, m - 1, d).toLocaleDateString('es-CO', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
}

/** Detecta el anti-patrón UTC en código fuente (guards / audits). */
export const UTC_YMD_ANTIPATTERN = /toISOString\(\)\s*\.\s*slice\(\s*0\s*,\s*10\s*\)/
