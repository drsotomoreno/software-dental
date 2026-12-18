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

function decodeJwtExpMs(token) {
  const parts = String(token || '').split('.')
  if (parts.length < 2) return null
  try {
    const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const json =
      typeof atob === 'function'
        ? atob(padded)
        : Buffer.from(parts[1], 'base64url').toString('utf8')
    const payload = JSON.parse(json)
    return payload?.exp ? Number(payload.exp) * 1000 : null
  } catch {
    return null
  }
}

/** ZIP firmado COL: vigencia ~60 minutos. */
export function isAlanubeSignedUrlExpired(url, now = Date.now()) {
  const raw = String(url || '').trim()
  if (!raw) return true
  try {
    const parsed = new URL(raw)
    const token = parsed.searchParams.get('token')
    const expMs = token ? decodeJwtExpMs(token) : null
    if (expMs) return expMs <= now
    const expires = Number(parsed.searchParams.get('Expires'))
    if (Number.isFinite(expires) && expires > 0) {
      const ms = expires < 1e12 ? expires * 1000 : expires
      return ms <= now
    }
  } catch {
    return false
  }
  return false
}

export function alanubePackageUrl(factura) {
  const zip = String(factura?.zip_url || '').trim()
  if (zip && !isAlanubeSignedUrlExpired(zip) && factura?.zip_expired !== true) return zip
  const pdf = String(factura?.pdf_url || '').trim()
  if (pdf && !isAlanubeSignedUrlExpired(pdf)) return pdf
  return ''
}

export function needsAlanubePackageRefresh(factura) {
  if (!factura) return false
  const estado = String(factura.estado || '').toUpperCase()
  if (estado === 'REJECTED' || estado === 'FAILED') return false
  const zip = String(factura.zip_url || '').trim()
  if (!zip) return isAlanubeAcceptedEstado(estado) || estado === 'WAITING_RESPONSE' || estado === 'PROCESSING'
  return Boolean(factura.zip_expired) || isAlanubeSignedUrlExpired(zip)
}
