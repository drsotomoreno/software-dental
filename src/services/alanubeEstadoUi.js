/** True when DIAN/Alanube accepted the invoice (with or without observations). */
export function isAlanubeAcceptedEstado(estado) {
  const e = String(estado || '').toUpperCase()
  return e === 'ACCEPTED' || e === 'ACCEPTED_WITH_OBSERVATIONS'
}

export function alanubeEstadoLabel(estado, cufe) {
  const e = String(estado || '').toUpperCase()
  if (e === 'ACCEPTED_WITH_OBSERVATIONS') {
    return cufe
      ? `Aceptada con observaciones · CUFE ${String(cufe).slice(0, 12)}…`
      : 'Aceptada con observaciones'
  }
  if (e === 'ACCEPTED') {
    return cufe ? `Aceptada · CUFE ${String(cufe).slice(0, 12)}…` : 'Aceptada · CUFE'
  }
  if (
    e === 'PROCESSING' ||
    e === 'PENDING' ||
    e === 'WAITING_RESPONSE' ||
    e === 'REGISTERED' ||
    e === 'SENT'
  ) {
    return 'En validación'
  }
  if (e === 'REJECTED') return 'Rechazada'
  if (e === 'FAILED') return 'Fallida'
  return e || 'Sin estado'
}

/** Panel tone: accepted (incl. observations) is never treated as fatal error. */
export function alanubeEstadoPanelClass(estado) {
  const e = String(estado || '').toUpperCase()
  if (e === 'ACCEPTED_WITH_OBSERVATIONS') {
    return 'border-amber-200 bg-amber-50 text-amber-950'
  }
  if (e === 'ACCEPTED') {
    return 'border-emerald-200 bg-emerald-50 text-emerald-900'
  }
  if (e === 'REJECTED' || e === 'FAILED') {
    return 'border-red-200 bg-red-50 text-red-800'
  }
  return 'border-sky-200 bg-sky-50 text-sky-900'
}

export function hasAlanubeDownloadUrl(url) {
  return Boolean(String(url || '').trim())
}
