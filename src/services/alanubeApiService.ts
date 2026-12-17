import { getStoredApiAuth } from '@/services/apiAuthService'

export type AlanubeCompanyStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED'
export type AlanubeRegimen = 'RST' | 'ORDINARIO' | 'NO_RESPONSABLE'
export type AlanubeTipoPersona = 'NATURAL' | 'JURIDICA'

export type AlanubeConfig = {
  id?: string
  clinica_id?: string
  alanube_company_id?: string | null
  company_status?: AlanubeCompanyStatus
  nit?: string | null
  dv?: string | null
  razon_social?: string | null
  tipo_persona?: AlanubeTipoPersona | null
  regimen_tributario?: AlanubeRegimen | null
  responsabilidad_fiscal?: string | null
  prefijo_fe?: string | null
  resolucion_numero?: string | null
  rango_desde?: number | null
  rango_hasta?: number | null
  fecha_desde?: string | null
  fecha_hasta?: string | null
  consecutivo_actual?: number
  servicios_salud_excluidos_iva?: boolean
}

export type AlanubeFactura = {
  id: string
  clinica_id: string
  paciente_id: string
  prefijo: string
  numero: number
  cufe?: string | null
  estado: string
  estado_dian?: string | null
  subtotal: number
  total_iva: number
  total: number
  xml_url?: string | null
  pdf_url?: string | null
  error_mensaje?: string | null
  created_at?: string
}

export type AlanubeInvoiceItem = {
  code?: string
  cups?: string
  description: string
  quantity: number
  unitPrice: number
  taxed?: boolean
}

type ApiEnvelope<T> = T & {
  success?: boolean
  ok?: boolean
  error?: string
  code?: string
}

function identityHeaders() {
  const auth = getStoredApiAuth()
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...(auth?.token ? { Authorization: `Bearer ${auth.token}` } : {}),
    ...(auth?.user?.email ? { 'X-Client-Email': String(auth.user.email) } : {}),
    ...(auth?.user?.id ? { 'X-Client-User-Id': String(auth.user.id) } : {}),
  }
}

async function authFetch<T>(url: string, init?: RequestInit): Promise<ApiEnvelope<T>> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...identityHeaders(),
      ...(init?.headers || {}),
    },
  })
  const payload = (await response.json().catch(() => ({}))) as ApiEnvelope<T>
  if (!response.ok || payload.ok === false || payload.success === false) {
    const error = new Error(payload.error || `Error HTTP ${response.status}`)
    ;(error as Error & { status?: number; code?: string }).status = response.status
    ;(error as Error & { status?: number; code?: string }).code = payload.code
    throw error
  }
  return payload
}

export async function fetchAlanubeConfig(): Promise<AlanubeConfig | null> {
  const payload = await authFetch<{ config: AlanubeConfig | null }>('/api/alanube/config')
  return payload.config ?? null
}

export async function saveAlanubeConfig(body: Partial<AlanubeConfig> & Record<string, unknown>) {
  return authFetch<{ config: AlanubeConfig }>('/api/alanube/config', {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

export async function fetchAlanubeAdquiriente(tipoDocumento: string, numeroDocumento: string) {
  const qs = new URLSearchParams({ tipoDocumento, numeroDocumento })
  const payload = await authFetch<{
    adquiriente: { name?: string | null; email?: string | null }
  }>(`/api/alanube/adquiriente?${qs}`)
  return payload.adquiriente
}

export async function emitirAlanubeFactura(body: {
  pacienteId: string
  historiaClinicaId?: string | null
  reciboCajaId?: string | null
  items: AlanubeInvoiceItem[]
  medioPago?: string
  observaciones?: string
  customer?: Record<string, unknown>
}) {
  return authFetch<{ factura: AlanubeFactura }>('/api/alanube/facturas', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export async function listAlanubeFacturas(params?: {
  pacienteId?: string
  estado?: string
}) {
  const qs = new URLSearchParams()
  if (params?.pacienteId) qs.set('pacienteId', params.pacienteId)
  if (params?.estado) qs.set('estado', params.estado)
  const suffix = qs.toString() ? `?${qs}` : ''
  const payload = await authFetch<{ facturas: AlanubeFactura[] }>(`/api/alanube/facturas${suffix}`)
  return payload.facturas || []
}

export async function sincronizarAlanubeFactura(id: string) {
  const payload = await authFetch<{ factura: AlanubeFactura }>(
    `/api/alanube/facturas/${encodeURIComponent(id)}/sincronizar`,
    { method: 'POST' },
  )
  return payload.factura
}

export function alanubeEstadoLabel(estado?: string | null, cufe?: string | null): string {
  const e = String(estado || '').toUpperCase()
  if (e === 'ACCEPTED' || e === 'ACCEPTED_WITH_OBSERVATIONS') {
    return cufe ? `Aceptada · CUFE ${cufe.slice(0, 12)}…` : 'Aceptada · CUFE'
  }
  if (e === 'PROCESSING' || e === 'PENDING' || e === 'WAITING_RESPONSE') return 'En validación'
  if (e === 'REJECTED') return 'Rechazada'
  if (e === 'FAILED') return 'Fallida'
  return e || 'Sin estado'
}
