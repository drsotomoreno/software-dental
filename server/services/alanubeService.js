/**
 * Alanube Colombia — API Reseller / Partner (e-provider COL v1).
 * No altera recibos de caja internos, RIPS/MUV ni WhatsApp.
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withPgClientInteractive } from './durableStore.js'
import { splitSqlStatements } from './consultasRepository.js'
import { computeNitDv } from '../../shared/nit.js'

const DIR = dirname(fileURLToPath(import.meta.url))
const MIGRATION_FILE = join(DIR, '../db/migrations/20261217120000_alanube_colombia_fe.sql')
const DEFAULT_SANDBOX_BASE = 'https://sandbox-api.alegra.com/e-provider/col/v1'

const COMPANY_STATUSES = new Set(['PENDING', 'ACTIVE', 'SUSPENDED'])
const TIPO_PERSONA = new Set(['NATURAL', 'JURIDICA'])
const REGIMENES = new Set(['RST', 'ORDINARIO', 'NO_RESPONSABLE'])

let schemaReady = null

/** @param {string} [raw] */
export function normalizeAlanubeBaseUrl(raw) {
  let url = String(raw || '').trim()
  if (!url) return DEFAULT_SANDBOX_BASE
  while (/^https?:\/\/https?:\/\//i.test(url)) {
    url = url.replace(/^https?:\/\//i, '')
  }
  if (!/^https?:\/\//i.test(url)) {
    url = `https://${url.replace(/^\/+/, '')}`
  }
  return url.replace(/\/+$/, '')
}

export function alanubeEnvActual() {
  const env = String(process.env.ALANUBE_ENV || 'sandbox').trim().toLowerCase()
  return env === 'production' || env === 'prod' ? 'production' : 'sandbox'
}

export function esAmbienteProduccion() {
  return alanubeEnvActual() === 'production'
}

/** Factura de habilitación/Sandbox. SETP y el rango 990000000–995000000 no son FEV de producción. */
export function esFacturaSandbox(row = {}) {
  const ambiente = String(row.ambiente || '').trim().toLowerCase()
  if (ambiente === 'sandbox') return true
  if (ambiente === 'production') return false
  const prefijo = String(row.prefijo || row.prefijo_fe || '').trim().toUpperCase()
  return prefijo === 'SETP'
}

export function ambienteDeConfig(row = {}) {
  const stored = String(row?.ambiente || '').trim().toLowerCase()
  if (stored === 'sandbox' || stored === 'production') return stored
  const prefijo = String(row?.prefijo_fe || '').trim().toUpperCase()
  const resolucion = String(row?.resolucion_numero || '').trim()
  if (prefijo === 'SETP' || resolucion === '18760000001') return 'sandbox'
  return ''
}

export function getAlanubeConfigFromEnv() {
  return {
    env: alanubeEnvActual(),
    baseUrl: normalizeAlanubeBaseUrl(process.env.ALANUBE_BASE_URL || DEFAULT_SANDBOX_BASE),
    token: String(process.env.ALANUBE_RESELLER_TOKEN || '').trim(),
    ...getAlanubeWebhookAuthConfig(),
  }
}

/** Colombia: Alanube no firma el webhook; se valida un header fijo configurado en la compañía. */
export function getAlanubeWebhookAuthConfig() {
  const headerName =
    String(process.env.ALANUBE_WEBHOOK_HEADER_NAME || 'x-api-key').trim().toLowerCase() || 'x-api-key'
  const headerValue = String(
    process.env.ALANUBE_WEBHOOK_HEADER_VALUE || process.env.ALANUBE_WEBHOOK_SECRET || '',
  ).trim()
  return {
    webhookHeaderName: headerName,
    webhookSecret: headerValue,
    webhookHeaderValue: headerValue,
  }
}

export function resolveAlanubeWebhookUrl() {
  const explicit = String(process.env.ALANUBE_WEBHOOK_URL || '').trim()
  if (explicit) return explicit.replace(/\/+$/, '')
  const base = String(process.env.APP_PUBLIC_URL || '').trim()
  if (base) return `${base.replace(/\/+$/, '')}/api/alanube/webhook`
  const env = String(process.env.ALANUBE_ENV || '').trim().toLowerCase()
  const nodeEnv = String(process.env.NODE_ENV || '').trim().toLowerCase()
  if (nodeEnv === 'production' || env === 'production' || env === 'prod') {
    return 'https://www.mihistoriadental.com/api/alanube/webhook'
  }
  return ''
}

/**
 * Webhooks COL por compañía (POST/PATCH /companies). Header fijo, sin firma criptográfica.
 */
export function buildAlanubeCompanyWebhooks() {
  const url = resolveAlanubeWebhookUrl()
  if (!url || !/^https?:\/\//i.test(url) || /localhost|127\.0\.0\.1/i.test(url)) return undefined
  const { webhookHeaderName, webhookHeaderValue } = getAlanubeWebhookAuthConfig()
  const hook = {
    url,
    status: 'active',
    ...(webhookHeaderValue ? { headers: { [webhookHeaderName]: webhookHeaderValue } } : {}),
  }
  return {
    general: { governmentStatusChanged: { ...hook } },
    invoices: { emissionFinished: { ...hook } },
    creditNotes: { emissionFinished: { ...hook } },
  }
}

export function maskAlanubeToken(token) {
  const t = String(token || '')
  if (!t) return '(vacío)'
  if (t.length <= 12) return `${t.slice(0, 2)}…(${t.length} chars)`
  return `${t.slice(0, 6)}…${t.slice(-4)} (${t.length} chars)`
}

/**
 * Reserva el siguiente consecutivo dentro del rango DIAN (lógica pura / FOR UPDATE).
 * @param {{ consecutivo_actual: number, rango_desde?: number|null, rango_hasta?: number|null, fecha_desde?: string|Date|null, fecha_hasta?: string|Date|null, prefijo_fe?: string|null, resolucion_numero?: string|null }} config
 * @param {Date} [now]
 */
export function assertAndNextConsecutivo(config, now = new Date()) {
  const prefijo = String(config?.prefijo_fe || '').trim()
  const resolucion = String(config?.resolucion_numero || '').trim()
  if (!prefijo) throw Object.assign(new Error('Falta prefijo FE en la configuración Alanube.'), { code: 'CONFIG_PREFIX' })
  if (!resolucion) {
    throw Object.assign(new Error('Falta número de resolución DIAN.'), { code: 'CONFIG_RESOLUTION' })
  }

  const desde = config?.fecha_desde ? new Date(config.fecha_desde) : null
  const hasta = config?.fecha_hasta ? new Date(config.fecha_hasta) : null
  const day = new Date(now)
  day.setHours(12, 0, 0, 0)
  if (desde && !Number.isNaN(desde.getTime())) {
    const start = new Date(desde)
    start.setHours(0, 0, 0, 0)
    if (day < start) {
      throw Object.assign(new Error('La resolución DIAN aún no está vigente.'), {
        code: 'RESOLUTION_NOT_STARTED',
      })
    }
  }
  if (hasta && !Number.isNaN(hasta.getTime())) {
    const end = new Date(hasta)
    end.setHours(23, 59, 59, 999)
    if (day > end) {
      throw Object.assign(new Error('La resolución DIAN está vencida.'), { code: 'RESOLUTION_EXPIRED' })
    }
  }

  const rangoDesde = Number(config?.rango_desde)
  const rangoHasta = Number(config?.rango_hasta)
  const actual = Number(config?.consecutivo_actual) || 0
  const floor = Number.isFinite(rangoDesde) && rangoDesde > 0 ? rangoDesde - 1 : 0
  const next = Math.max(actual, floor) + 1

  if (Number.isFinite(rangoHasta) && rangoHasta > 0 && next > rangoHasta) {
    throw Object.assign(new Error(`Consecutivo ${next} supera el rango autorizado (${rangoHasta}).`), {
      code: 'RANGE_EXHAUSTED',
    })
  }
  if (Number.isFinite(rangoDesde) && rangoDesde > 0 && next < rangoDesde) {
    throw Object.assign(new Error(`Consecutivo ${next} es inferior al rango autorizado (${rangoDesde}).`), {
      code: 'RANGE_BELOW',
    })
  }

  return { prefijo, numero: next, resolucion }
}

/** Resolución técnica Sandbox COL (guía Alanube createinvoice / habilitación). */
export const ALANUBE_SANDBOX_RESOLUTION = {
  resolutionNumber: '18760000001',
  prefix: 'SETP',
  minNumber: 990000000,
  maxNumber: 995000000,
  startDate: '2019-01-19',
  endDate: '2030-01-19',
  technicalKey: 'fc8eac422eba16e22ffd8c6f94b3f40a6e38162c',
}

export const ALANUBE_SANDBOX_TESTSET_GOVERNMENT_ID = 'a70562e0-631e-4ceb-aa65-36887b57dc17'
export const ALANUBE_SANDBOX_COMPANY_ID = '01M8Q0S17WG3RYR0N1SVPKVBG3'

export function esCompanyIdSandbox(companyId) {
  return String(companyId || '').trim() === ALANUBE_SANDBOX_COMPANY_ID
}

/**
 * Resolución DIAN para POST /invoices (campos requeridos COL v1).
 * @param {{ prefijo_fe?: string|null, resolucion_numero?: string|null, rango_desde?: number|null, rango_hasta?: number|null, fecha_desde?: string|Date|null, fecha_hasta?: string|Date|null, technical_key?: string|null }} config
 */
export function buildAlanubeResolution(config = {}) {
  const sandbox = !esAmbienteProduccion()
  const base = sandbox ? { ...ALANUBE_SANDBOX_RESOLUTION } : {}
  const prefix = String(config.prefijo_fe || base.prefix || '').trim() || (sandbox ? 'SETP' : '')
  const resolutionNumber =
    String(config.resolucion_numero || base.resolutionNumber || '').trim() ||
    (sandbox ? ALANUBE_SANDBOX_RESOLUTION.resolutionNumber : '')
  const minNumber =
    Number(config.rango_desde) > 0
      ? Number(config.rango_desde)
      : sandbox
        ? ALANUBE_SANDBOX_RESOLUTION.minNumber
        : undefined
  const maxNumber =
    Number(config.rango_hasta) > 0
      ? Number(config.rango_hasta)
      : sandbox
        ? ALANUBE_SANDBOX_RESOLUTION.maxNumber
        : undefined
  const startDate = toDateOnly(config.fecha_desde) || (sandbox ? base.startDate : undefined)
  const endDate = toDateOnly(config.fecha_hasta) || (sandbox ? base.endDate : undefined)
  const technicalKey =
    String(config.technical_key || process.env.ALANUBE_TECHNICAL_KEY || '').trim() ||
    (sandbox ? ALANUBE_SANDBOX_RESOLUTION.technicalKey : undefined)

  return {
    resolutionNumber,
    prefix,
    minNumber,
    maxNumber,
    startDate,
    endDate,
    technicalKey,
  }
}

/**
 * Mapea ítems odontológicos a líneas Alanube COL v1 + totales.
 * @param {Array<{ code?: string, cups?: string, description?: string, quantity?: number, unitPrice?: number, unitValue?: number, taxed?: boolean }>} items
 * @param {{ serviciosSaludExcluidosIva?: boolean }} opts
 */
export function mapOdontologyItemsToAlanube(items, opts = {}) {
  const excludeIva = opts.serviciosSaludExcluidosIva !== false
  const lines = []
  let subtotal = 0
  let totalIva = 0

  for (const raw of items || []) {
    const quantity = Math.max(0, Number(raw?.quantity) || 0)
    const unitPrice = Number(raw?.unitPrice ?? raw?.unitValue ?? 0) || 0
    const description = String(raw?.description || '').trim() || 'Servicio odontológico'
    const code = String(raw?.code || raw?.cups || '').trim() || '890203'
    const lineSubtotal = round2(quantity * unitPrice)
    const forceTaxed = raw?.taxed === true
    const applyIva = forceTaxed || (!excludeIva && raw?.taxed !== false)
    const ivaRate = applyIva ? 19 : 0
    const lineIva = round2(lineSubtotal * (ivaRate / 100))
    const lineTotal = round2(lineSubtotal + lineIva)

    subtotal = round2(subtotal + lineSubtotal)
    totalIva = round2(totalIva + lineIva)

    lines.push({
      code,
      description,
      quantity,
      price: unitPrice,
      discount: 0,
      discountAmount: 0,
      unitCode: String(raw?.unitCode || '94'),
      subtotal: lineSubtotal,
      taxAmount: lineIva,
      total: lineTotal,
      taxes: [
        {
          taxCode: '01',
          taxAmount: lineIva,
          taxPercentage: ivaRate === 0 ? '0.00' : '19.00',
          taxableAmount: lineSubtotal,
        },
      ],
      _lineSubtotal: lineSubtotal,
      _lineIva: lineIva,
      _excludedIva: !applyIva,
    })
  }

  const total = round2(subtotal + totalIva)
  return {
    items: lines.map(({ _lineSubtotal, _lineIva, _excludedIva, ...rest }) => rest),
    meta: lines.map((l) => ({
      code: l.code,
      excludedIva: l._excludedIva,
      lineSubtotal: l._lineSubtotal,
      lineIva: l._lineIva,
    })),
    subtotal,
    totalIva,
    total,
    totalAmounts: {
      grossTotal: subtotal,
      taxableTotal: subtotal,
      taxTotal: totalIva,
      discountTotal: 0,
      chargeTotal: 0,
      advanceTotal: 0,
      payableTotal: total,
      currencyCode: 'COP',
    },
  }
}

/**
 * Cliente/adquiriente en formato flat COL v1 (createinvoice).
 * @param {Record<string, unknown>} customer
 */
export function buildAlanubeCustomer(customer = {}) {
  const identificationType =
    mapDocTypeToDian(customer.identificationType || customer.tipoDocumento || 'CC') || '13'
  const identificationNumber = String(
    customer.identificationNumber || customer.numeroDocumento || '',
  ).replace(/\D/g, '')
  const isCompany =
    String(customer.legalOrganizationType || '').toLowerCase() === 'company' ||
    Number(customer.organizationType) === 1 ||
    identificationType === '31'

  return {
    name: String(customer.name || customer.nombre || 'Paciente').trim() || 'Paciente',
    organizationType: isCompany ? 1 : 2,
    identificationType,
    identificationNumber,
    dv: identificationType === '31' ? String(customer.dv || '').replace(/\D/g, '').slice(0, 1) || undefined : undefined,
    email: String(customer.email || '').trim() || undefined,
    phone: customer.phone ? String(customer.phone) : undefined,
    address: customer.address || {
      address: String(customer.addressLine || 'Calle 1 # 1-01').trim(),
      city: String(customer.city || '11001'),
      department: String(customer.department || '11'),
      country: 'CO',
    },
  }
}

export function extractAlanubeCompanyId(body) {
  if (!body || typeof body !== 'object') return null
  return (
    body.id ||
    body.company?.id ||
    body.data?.id ||
    body.data?.company?.id ||
    null
  )
}

/**
 * Extrae id de factura desde el body Alanube o desde la URL S3 de files.xml/pdf.
 * @param {Record<string, unknown>|null|undefined} body
 */
export function extractAlanubeInvoiceId(body) {
  if (!body || typeof body !== 'object') return null
  const direct =
    body.id ||
    body.invoice?.id ||
    body.data?.id ||
    body.document?.id ||
    null
  if (direct) return String(direct)
  const xml = String(body.files?.xml || body.xmlUrl || body.xml || '')
  const pdf = String(body.files?.pdf || body.pdfUrl || body.pdf || '')
  const fromUrl = `${xml}\n${pdf}`.match(/\/invoices\/([A-Z0-9]+)\//i)
  return fromUrl?.[1] || null
}

export function unwrapAlanubeInvoice(body) {
  if (!body || typeof body !== 'object') return {}
  if (body.invoice && typeof body.invoice === 'object') return body.invoice
  return body
}

function pickFilesObject(body) {
  if (!body || typeof body !== 'object') return {}
  const nested = body.invoice && typeof body.invoice === 'object' ? body.invoice.files : null
  const top = body.files && typeof body.files === 'object' ? body.files : null
  return { ...(nested || {}), ...(top || {}) }
}

function firstNonEmptyUrl(...candidates) {
  for (const value of candidates) {
    const text = String(value || '').trim()
    if (text) return text
  }
  return null
}

/**
 * Archivos COL: xml, attachedDocument y zip firmado (60 min).
 * En rechazos suele llegar solo xml; zip puede ser null y se refresca con GET /invoices/{id}.
 */
export function extractAlanubeDocumentFiles(body) {
  if (!body || typeof body !== 'object') {
    return { xml: null, pdf: null, zip: null, attachedDocument: null }
  }
  const files = pickFilesObject(body)
  const zipRaw = Object.prototype.hasOwnProperty.call(files, 'zip') ? files.zip : body.zip
  return {
    xml: firstNonEmptyUrl(files.xml, body.xmlUrl, body.xml, body.invoice?.xmlUrl),
    pdf: firstNonEmptyUrl(files.pdf, body.pdfUrl, body.pdf, body.invoice?.pdfUrl),
    zip: zipRaw == null ? null : firstNonEmptyUrl(zipRaw),
    attachedDocument: firstNonEmptyUrl(
      files.attachedDocument,
      files.attached_document,
      body.attachedDocument,
    ),
  }
}

/** El ZIP de Alanube COL es un enlace firmado de ~60 minutos. */
export function isAlanubeSignedUrlExpired(url, now = Date.now()) {
  const raw = String(url || '').trim()
  if (!raw) return true
  try {
    const parsed = new URL(raw)
    const token = parsed.searchParams.get('token')
    if (token && token.split('.').length >= 2) {
      const payloadJson = Buffer.from(token.split('.')[1], 'base64url').toString('utf8')
      const payload = JSON.parse(payloadJson)
      if (payload?.exp) return Number(payload.exp) * 1000 <= now
    }
    const amzDate = parsed.searchParams.get('X-Amz-Date')
    const amzExpires = Number(parsed.searchParams.get('X-Amz-Expires'))
    if (amzDate && Number.isFinite(amzExpires) && amzExpires > 0) {
      const stamped = Date.parse(
        `${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}Z`,
      )
      if (!Number.isNaN(stamped)) return stamped + amzExpires * 1000 <= now
    }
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

export function shouldHydrateAlanubeInvoice(body) {
  const doc = unwrapAlanubeInvoice(body)
  const status = String(doc.status || body?.status || '').toUpperCase()
  const files = extractAlanubeDocumentFiles(body)
  if (status === 'WAITING_RESPONSE' || status === 'REGISTERED') return true
  if (!files.zip) return true
  if (isAlanubeSignedUrlExpired(files.zip)) return true
  return false
}

export function mergeAlanubeInvoiceBodies(primary, hydrated) {
  const base = primary && typeof primary === 'object' ? primary : {}
  const extra = hydrated && typeof hydrated === 'object' ? hydrated : {}
  return {
    ...base,
    ...extra,
    invoice: extra.invoice || base.invoice,
    files: {
      ...pickFilesObject(base),
      ...pickFilesObject(extra),
    },
  }
}

/**
 * Interpreta errores AEP de Alanube para la máquina de estados local.
 * @param {unknown} errorBody
 * @param {number} [httpStatus]
 */
export function interpretAlanubeInvoiceError(errorBody, httpStatus = 400) {
  const codes = extractErrorCodes(errorBody)
  if (codes.includes('AEP6009')) {
    return {
      action: 'SYNC_EXISTING',
      estado: 'ACCEPTED',
      code: 'AEP6009',
      message: 'La factura ya está registrada y aceptada; sincronizar sin duplicar.',
    }
  }
  if (codes.includes('AEP6010')) {
    return {
      action: 'MARK_PROCESSING',
      estado: 'PROCESSING',
      code: 'AEP6010',
      message: 'La factura ya fue enviada y está en proceso ante la DIAN.',
    }
  }
  if (codes.includes('AEP6011')) {
    return {
      action: 'REJECT_RULE_90',
      estado: 'REJECTED',
      code: 'AEP6011',
      message: 'Rechazo Regla 90: numeración ya usada en DIAN.',
    }
  }
  return {
    action: 'FAIL',
    estado: 'FAILED',
    code: codes[0] || `HTTP_${httpStatus}`,
    message: firstErrorMessage(errorBody) || `Error Alanube HTTP ${httpStatus}`,
  }
}

/**
 * Mapea status/legalStatus Alanube → columnas locales.
 * @param {{ status?: string, legalStatus?: string|null }} remote
 */
export function mapRemoteInvoiceState(remote = {}) {
  const status = String(remote.status || '').toUpperCase()
  const legal = remote.legalStatus ? String(remote.legalStatus).toUpperCase() : null

  let estado = 'PROCESSING'
  if (status === 'FAILED') estado = 'FAILED'
  else if (status === 'WAITING_RESPONSE') estado = 'WAITING_RESPONSE'
  else if (status === 'REGISTERED') estado = 'PROCESSING'
  else if (status === 'SENT' || legal) {
    if (legal === 'REJECTED') estado = 'REJECTED'
    else if (legal === 'ACCEPTED_WITH_OBSERVATIONS') estado = 'ACCEPTED_WITH_OBSERVATIONS'
    else if (legal === 'ACCEPTED') estado = 'ACCEPTED'
    else if (status === 'SENT') estado = 'PROCESSING'
  }

  return { estado, estado_dian: legal }
}

/**
 * Idempotencia de webhooks: misma factura + mismo veredicto → no-op.
 * @param {{ estado?: string, estado_dian?: string|null, cufe?: string|null }} current
 * @param {{ estado: string, estado_dian?: string|null, cufe?: string|null }} incoming
 */
export function shouldApplyWebhookUpdate(current, incoming) {
  if (!current) return true
  const sameEstado = String(current.estado || '') === String(incoming.estado || '')
  const sameDian = String(current.estado_dian || '') === String(incoming.estado_dian || '')
  const sameCufe =
    !incoming.cufe ||
    !current.cufe ||
    String(current.cufe) === String(incoming.cufe)
  return !(sameEstado && sameDian && sameCufe)
}

export function normalizeRegimeCode(responsabilidad, regimen) {
  const raw = String(responsabilidad || '').trim().toUpperCase().replace(/\s+/g, '')
  if (/^(?:[A-Z]-?\d{1,3}|R-99-PN)(?:;(?:[A-Z]-?\d{1,3}|R-99-PN))*$/.test(raw)) return raw
  const first = raw.split(/[;,]/)[0]
  if (/^(?:[A-Z]-?\d{1,3}|R-99-PN)$/.test(first)) return first
  return defaultRegimeCode(regimen)
}

export function assertDatosFiscalesEmisor(configData = {}) {
  const tipo = String(configData.tipo_persona || '').toUpperCase()
  const direccion = String(configData.direccion_fiscal || configData.addressLine || configData.address?.address || '').trim()
  const departamento = String(
    configData.departamento_codigo || configData.department || configData.address?.department || '',
  )
    .replace(/\D/g, '')
    .slice(0, 2)
  const ciudad = String(configData.ciudad_codigo || configData.city || configData.address?.city || '')
    .replace(/\D/g, '')
    .slice(0, 5)
  const pais = String(configData.pais || configData.address?.country || '').trim().toUpperCase().slice(0, 2)
  const email = String(configData.email_fiscal || configData.email || '').trim()
  const telefono = String(configData.telefono || configData.phone || '').replace(/\D/g, '')
  const ciiu = String(
    Array.isArray(configData.economicActivities)
      ? configData.economicActivities[0]
      : configData.ciiu || configData.economicActivities || '',
  )
    .replace(/\D/g, '')
    .slice(0, 10)

  if (direccion.length < 5) {
    throw Object.assign(new Error('La dirección fiscal del emisor es obligatoria.'), { code: 'VALIDATION' })
  }
  if (!/^\d{2}$/.test(departamento)) {
    throw Object.assign(new Error('El departamento DANE del emisor debe tener 2 dígitos.'), { code: 'VALIDATION' })
  }
  if (!/^\d{5}$/.test(ciudad) || !ciudad.startsWith(departamento)) {
    throw Object.assign(
      new Error('El municipio DANE debe tener 5 dígitos y corresponder al departamento.'),
      { code: 'VALIDATION' },
    )
  }
  if (!/^[A-Z]{2}$/.test(pais)) {
    throw Object.assign(new Error('El país del emisor debe ser un código ISO de 2 letras.'), { code: 'VALIDATION' })
  }
  if (!email.includes('@')) {
    throw Object.assign(new Error('El correo fiscal del emisor es obligatorio.'), { code: 'VALIDATION' })
  }
  if (telefono.length < 7) {
    throw Object.assign(new Error('El teléfono fiscal del emisor es obligatorio.'), { code: 'VALIDATION' })
  }
  if (!/^\d{3,10}$/.test(ciiu)) {
    throw Object.assign(new Error('La actividad económica CIIU del emisor es obligatoria.'), { code: 'VALIDATION' })
  }
  if (tipo === 'NATURAL' && String(configData.razon_social || '').trim().length < 5) {
    throw Object.assign(new Error('El nombre completo debe tener al menos 5 caracteres.'), { code: 'VALIDATION' })
  }
  return { direccion, departamento, ciudad, pais, email, telefono, ciiu }
}

export function mapCompanyPayloadFromConfig(configData) {
  const nit = String(configData.nit || '').replace(/\D/g, '')
  const dvInformado = String(configData.dv || '').replace(/\D/g, '').slice(0, 1)
  let dv = dvInformado
  const tipo = String(configData.tipo_persona || '').toUpperCase()
  if (tipo !== 'NATURAL' && tipo !== 'JURIDICA') {
    throw Object.assign(new Error('Seleccione el tipo de persona del emisor.'), { code: 'VALIDATION' })
  }
  const name = String(configData.razon_social || '').trim()
  if (name.length < 5) {
    throw Object.assign(
      new Error(
        tipo === 'NATURAL'
          ? 'El nombre completo debe tener al menos 5 caracteres.'
          : 'La razón social debe tener al menos 5 caracteres.',
      ),
      { code: 'VALIDATION' },
    )
  }
  if (!nit || nit.length < 5) {
    throw Object.assign(new Error('El NIT o la cédula del emisor es obligatorio.'), { code: 'VALIDATION' })
  }
  if (!dv && tipo === 'NATURAL') dv = String(computeNitDv(nit))
  if (!dv) {
    throw Object.assign(new Error('El DV es obligatorio para persona jurídica.'), { code: 'VALIDATION' })
  }
  if (dvInformado && Number(dvInformado) !== computeNitDv(nit)) {
    throw Object.assign(new Error('El DV no corresponde al NIT o la cédula del emisor.'), { code: 'VALIDATION' })
  }

  const fiscal = assertDatosFiscalesEmisor(configData)
  const organizationType = tipo === 'NATURAL' ? 2 : 1
  // Persona natural con cédula y sin DV: tipo 13. Si informa DV, el RUT la identifica como NIT (31).
  const identificationType = tipo === 'NATURAL' ? (dvInformado ? '31' : '13') : '31'
  const regimeCode = normalizeRegimeCode(configData.responsabilidad_fiscal, configData.regimen_tributario)

  const payload = {
    name,
    tradeName: name,
    identification: nit,
    dv,
    useAlegraCertificate: configData.useAlegraCertificate !== false,
    organizationType,
    identificationType,
    regimeCode,
    email: fiscal.email,
    phone: fiscal.telefono,
    address: {
      address: fiscal.direccion,
      city: fiscal.ciudad,
      department: fiscal.departamento,
      country: fiscal.pais,
    },
    economicActivities: [fiscal.ciiu],
    webhooks: configData.webhooks || buildAlanubeCompanyWebhooks() || undefined,
  }
  // Solo en alta: associated. No forzar type al actualizar una main existente.
  if (configData.type) payload.type = configData.type
  else if (!configData.alanube_company_id && !configData.skipType) payload.type = 'associated'
  return payload
}

export function buildAlanubeInvoiceCompany(cfg = {}) {
  const fiscal = assertDatosFiscalesEmisor({
    ...cfg,
    email: cfg.email_fiscal || cfg.email,
    telefono: cfg.telefono || cfg.phone,
  })
  return {
    id: cfg.alanube_company_id,
    email: fiscal.email,
    phone: fiscal.telefono,
    address: {
      address: fiscal.direccion,
      city: fiscal.ciudad,
      department: fiscal.departamento,
      country: fiscal.pais,
    },
  }
}

function defaultRegimeCode(regimen) {
  const r = String(regimen || '').toUpperCase()
  if (r === 'NO_RESPONSABLE') return 'R-99-PN'
  if (r === 'RST') return 'O-47'
  return 'O-13'
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function isUuid(value) {
  return UUID_RE.test(String(value || '').trim())
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100
}

function toDateOnly(value) {
  if (!value) return null
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10)
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return null
  return d.toISOString().slice(0, 10)
}

function extractErrorCodes(body) {
  if (!body) return []
  if (Array.isArray(body)) {
    return body.map((e) => String(e?.code || '').trim()).filter(Boolean)
  }
  if (Array.isArray(body.errors)) {
    return body.errors.map((e) => String(e?.code || '').trim()).filter(Boolean)
  }
  if (body.code) return [String(body.code)]
  return []
}

function firstErrorMessage(body) {
  if (!body) return ''
  if (Array.isArray(body) && body[0]?.message) return String(body[0].message)
  if (Array.isArray(body?.errors) && body.errors[0]?.message) return String(body.errors[0].message)
  if (body.message) return String(body.message)
  if (typeof body === 'string') return body
  return ''
}

export async function ensureAlanubeSchema() {
  if (!schemaReady) {
    schemaReady = withPgClientInteractive(async (client) => {
      const sql = await readFile(MIGRATION_FILE, 'utf8')
      for (const statement of splitSqlStatements(sql)) {
        await client.query(statement)
      }
    }).catch((error) => {
      schemaReady = null
      throw error
    })
  }
  return schemaReady
}

async function alanubeFetch(path, { method = 'GET', body, idempotencyKey } = {}) {
  const { baseUrl, token } = getAlanubeConfigFromEnv()
  if (!token) {
    const err = new Error('Falta ALANUBE_RESELLER_TOKEN en el entorno del servidor.')
    err.code = 'ALANUBE_TOKEN_MISSING'
    throw err
  }
  const url = `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey

  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let parsed = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = text
  }
  return { ok: response.ok, status: response.status, body: parsed, headers: response.headers }
}

function rowConfig(row) {
  if (!row) return null
  return {
    id: row.id,
    clinica_id: row.clinica_id,
    alanube_company_id: row.alanube_company_id,
    company_status: row.company_status,
    nit: row.nit,
    dv: row.dv,
    razon_social: row.razon_social,
    tipo_persona: row.tipo_persona,
    regimen_tributario: row.regimen_tributario,
    responsabilidad_fiscal: row.responsabilidad_fiscal,
    prefijo_fe: row.prefijo_fe,
    resolucion_numero: row.resolucion_numero,
    rango_desde: row.rango_desde == null ? null : Number(row.rango_desde),
    rango_hasta: row.rango_hasta == null ? null : Number(row.rango_hasta),
    fecha_desde: row.fecha_desde,
    fecha_hasta: row.fecha_hasta,
    consecutivo_actual: Number(row.consecutivo_actual) || 0,
    servicios_salud_excluidos_iva: row.servicios_salud_excluidos_iva !== false,
    direccion_fiscal: row.direccion_fiscal || null,
    departamento_codigo: row.departamento_codigo || null,
    ciudad_codigo: row.ciudad_codigo || null,
    pais: row.pais || null,
    email_fiscal: row.email_fiscal || null,
    telefono: row.telefono || null,
    ciiu: row.ciiu || null,
    ambiente: ambienteDeConfig(row) || null,
    alanube_company_id_sandbox: row.alanube_company_id_sandbox || null,
    technical_key_configurada: Boolean(String(row.technical_key || '').trim()),
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

function rowFactura(row) {
  if (!row) return null
  return {
    id: row.id,
    clinica_id: row.clinica_id,
    paciente_id: row.paciente_id,
    historia_clinica_id: row.historia_clinica_id,
    recibo_caja_id: row.recibo_caja_id,
    alanube_invoice_id: row.alanube_invoice_id,
    prefijo: row.prefijo,
    numero: Number(row.numero),
    cufe: row.cufe,
    estado: row.estado,
    estado_dian: row.estado_dian,
    subtotal: Number(row.subtotal) || 0,
    total_iva: Number(row.total_iva) || 0,
    total: Number(row.total) || 0,
    xml_url: row.xml_url,
    pdf_url: row.pdf_url,
    zip_url: row.zip_url || null,
    attached_document_url: row.attached_document_url || null,
    zip_expired: isAlanubeSignedUrlExpired(row.zip_url),
    ambiente: esFacturaSandbox(row) ? 'sandbox' : row.ambiente || 'production',
    rips_cuv: row.rips_cuv,
    payload_enviado: row.payload_enviado,
    respuesta_alanube: row.respuesta_alanube,
    error_mensaje: row.error_mensaje,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

export async function getConfiguracion(clinicaId) {
  await ensureAlanubeSchema()
  return withPgClientInteractive(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM clinica_alanube_config WHERE clinica_id::text = $1::text LIMIT 1`,
      [String(clinicaId)],
    )
    return rowConfig(rows[0] || null)
  })
}

/**
 * Persiste config local y registra/actualiza empresa en Alanube.
 */
export async function guardarConfiguracionYRegistrarEmpresa(clinicaId, configData = {}) {
  await ensureAlanubeSchema()
  const clinica = String(clinicaId || '').trim()
  if (!clinica) {
    const err = new Error('clinicaId es obligatorio.')
    err.code = 'VALIDATION'
    throw err
  }

  const tipo = String(configData.tipo_persona || '').toUpperCase()
  const regimen = String(configData.regimen_tributario || 'ORDINARIO').toUpperCase()
  if (!TIPO_PERSONA.has(tipo)) {
    throw Object.assign(new Error('Seleccione el tipo de persona del emisor.'), { code: 'VALIDATION' })
  }
  if (regimen && !REGIMENES.has(regimen)) {
    throw Object.assign(new Error('regimen_tributario inválido.'), { code: 'VALIDATION' })
  }

  return withPgClientInteractive(async (client) => {
    await client.query('BEGIN')
    try {
      const existing = await client.query(
        `SELECT * FROM clinica_alanube_config WHERE clinica_id::text = $1::text FOR UPDATE`,
        [clinica],
      )
      const prev = existing.rows[0] || null
      const ambienteOperacion = alanubeEnvActual()
      const ambientePrevio = ambienteDeConfig(prev || {})
      const prefijoNuevo = String(configData.prefijo_fe || prev?.prefijo_fe || '').trim().toUpperCase()
      const resolucionNueva = String(configData.resolucion_numero || prev?.resolucion_numero || '').trim()
      if (ambienteOperacion === 'production') {
        if (prefijoNuevo === 'SETP' || resolucionNueva === '18760000001') {
          throw Object.assign(
            new Error('La resolución Sandbox SETP no puede usarse para emitir FEV de producción.'),
            { code: 'SANDBOX_RESOLUTION' },
          )
        }
      }
      const cambiaDeSandboxAProduccion =
        ambienteOperacion === 'production' && ambientePrevio === 'sandbox' && Boolean(prev?.alanube_company_id)
      let alanubeCompanyId = cambiaDeSandboxAProduccion
        ? null
        : prev?.alanube_company_id || configData.alanube_company_id || null
      let companyStatus = cambiaDeSandboxAProduccion ? 'PENDING' : prev?.company_status || 'PENDING'
      const companyIdSandbox =
        prev?.alanube_company_id_sandbox ||
        (ambientePrevio === 'sandbox' ? prev?.alanube_company_id : null) ||
        null
      const technicalKey =
        String(configData.technical_key || '').trim() ||
        String(prev?.technical_key || '').trim() ||
        null

      // Recalcular payload sin forzar type=associated si ya hay company id (posible main).
      const payload = mapCompanyPayloadFromConfig({
        ...prev,
        ...configData,
        tipo_persona: tipo,
        regimen_tributario: regimen,
        direccion_fiscal: configData.direccion_fiscal || prev?.direccion_fiscal,
        departamento_codigo: configData.departamento_codigo || prev?.departamento_codigo,
        ciudad_codigo: configData.ciudad_codigo || prev?.ciudad_codigo,
        pais: configData.pais || prev?.pais,
        email_fiscal: configData.email_fiscal || configData.email || prev?.email_fiscal,
        telefono: configData.telefono || prev?.telefono,
        ciiu: configData.ciiu || prev?.ciiu,
        alanube_company_id: alanubeCompanyId,
        skipType: Boolean(alanubeCompanyId),
      })

      let remote
      if (alanubeCompanyId) {
        remote = await alanubeFetch(`/companies/${encodeURIComponent(alanubeCompanyId)}`, {
          method: 'PATCH',
          body: payload,
        })
      } else {
        remote = await alanubeFetch('/companies', { method: 'POST', body: payload })
      }

      if (!remote.ok) {
        const msg = firstErrorMessage(remote.body) || `Alanube companies HTTP ${remote.status}`
        const err = new Error(msg)
        err.code = extractErrorCodes(remote.body)[0] || 'ALANUBE_COMPANY'
        err.status = remote.status
        err.body = remote.body
        throw err
      }

      alanubeCompanyId = extractAlanubeCompanyId(remote.body) || alanubeCompanyId || null
      const companyObj = remote.body?.company || remote.body || {}
      const govRaw = companyObj.governmentStatus
      const gov = String(
        (typeof govRaw === 'object' && govRaw ? govRaw.status || govRaw.code : govRaw) ||
          companyObj.status ||
          '',
      ).toUpperCase()
      if (gov === 'AUTHORIZED' || gov === 'ACTIVE') companyStatus = 'ACTIVE'
      else if (gov === 'SUSPENDED' || gov === 'INACTIVE') companyStatus = 'SUSPENDED'
      else if (alanubeCompanyId) companyStatus = COMPANY_STATUSES.has(companyStatus) ? companyStatus : 'PENDING'

      const params = [
        clinica,
        alanubeCompanyId,
        companyStatus,
        String(configData.nit || '').replace(/\D/g, ''),
        String(payload.dv || configData.dv || '').replace(/\D/g, '').slice(0, 1),
        String(configData.razon_social || '').trim(),
        tipo,
        regimen,
        String(configData.responsabilidad_fiscal || payload.regimeCode || '').trim(),
        String(configData.prefijo_fe || '').trim().toUpperCase(),
        String(configData.resolucion_numero || '').trim(),
        configData.rango_desde == null || configData.rango_desde === '' ? null : Number(configData.rango_desde),
        configData.rango_hasta == null || configData.rango_hasta === '' ? null : Number(configData.rango_hasta),
        configData.fecha_desde || null,
        configData.fecha_hasta || null,
        configData.consecutivo_actual == null || configData.consecutivo_actual === ''
          ? prev
            ? Number(prev.consecutivo_actual) || 0
            : 0
          : Number(configData.consecutivo_actual) || 0,
        configData.servicios_salud_excluidos_iva !== false,
        String(configData.direccion_fiscal || prev?.direccion_fiscal || '').trim() || null,
        String(configData.departamento_codigo || prev?.departamento_codigo || '').replace(/\D/g, '').slice(0, 2) || null,
        String(configData.ciudad_codigo || prev?.ciudad_codigo || '').replace(/\D/g, '').slice(0, 5) || null,
        String(configData.pais || prev?.pais || '').trim().toUpperCase().slice(0, 2) || null,
        String(configData.email_fiscal || configData.email || prev?.email_fiscal || '').trim() || null,
        String(configData.telefono || prev?.telefono || '').trim() || null,
        String(configData.ciiu || prev?.ciiu || '').replace(/\D/g, '').slice(0, 10) || null,
        ambienteOperacion,
        companyIdSandbox,
        technicalKey,
      ]

      const { rows } = await client.query(
        `INSERT INTO clinica_alanube_config (
            clinica_id, alanube_company_id, company_status, nit, dv, razon_social,
            tipo_persona, regimen_tributario, responsabilidad_fiscal, prefijo_fe,
            resolucion_numero, rango_desde, rango_hasta, fecha_desde, fecha_hasta,
            consecutivo_actual, servicios_salud_excluidos_iva,
            direccion_fiscal, departamento_codigo, ciudad_codigo, pais,
            email_fiscal, telefono, ciiu, ambiente, alanube_company_id_sandbox,
            technical_key, updated_at
          ) VALUES (
            $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text,
            $7::text, $8::text, $9::text, $10::text,
            $11::text, $12::int, $13::int, $14::date, $15::date,
            $16::int, $17::boolean,
            $18::text, $19::text, $20::text, $21::text,
            $22::text, $23::text, $24::text, $25::text, $26::text,
            $27::text, NOW()
          )
          ON CONFLICT (clinica_id) DO UPDATE SET
            alanube_company_id = EXCLUDED.alanube_company_id,
            company_status = EXCLUDED.company_status,
            nit = EXCLUDED.nit,
            dv = EXCLUDED.dv,
            razon_social = EXCLUDED.razon_social,
            tipo_persona = EXCLUDED.tipo_persona,
            regimen_tributario = EXCLUDED.regimen_tributario,
            responsabilidad_fiscal = EXCLUDED.responsabilidad_fiscal,
            prefijo_fe = EXCLUDED.prefijo_fe,
            resolucion_numero = EXCLUDED.resolucion_numero,
            rango_desde = EXCLUDED.rango_desde,
            rango_hasta = EXCLUDED.rango_hasta,
            fecha_desde = EXCLUDED.fecha_desde,
            fecha_hasta = EXCLUDED.fecha_hasta,
            consecutivo_actual = EXCLUDED.consecutivo_actual,
            servicios_salud_excluidos_iva = EXCLUDED.servicios_salud_excluidos_iva,
            direccion_fiscal = COALESCE(EXCLUDED.direccion_fiscal, clinica_alanube_config.direccion_fiscal),
            departamento_codigo = COALESCE(EXCLUDED.departamento_codigo, clinica_alanube_config.departamento_codigo),
            ciudad_codigo = COALESCE(EXCLUDED.ciudad_codigo, clinica_alanube_config.ciudad_codigo),
            pais = COALESCE(EXCLUDED.pais, clinica_alanube_config.pais),
            email_fiscal = COALESCE(EXCLUDED.email_fiscal, clinica_alanube_config.email_fiscal),
            telefono = COALESCE(EXCLUDED.telefono, clinica_alanube_config.telefono),
            ciiu = COALESCE(EXCLUDED.ciiu, clinica_alanube_config.ciiu),
            ambiente = EXCLUDED.ambiente,
            alanube_company_id_sandbox = COALESCE(
              EXCLUDED.alanube_company_id_sandbox,
              clinica_alanube_config.alanube_company_id_sandbox
            ),
            technical_key = COALESCE(EXCLUDED.technical_key, clinica_alanube_config.technical_key),
            updated_at = NOW()
          RETURNING *`,
        params,
      )

      await client.query('COMMIT')
      return { config: rowConfig(rows[0]), alanube: remote.body }
    } catch (error) {
      try {
        await client.query('ROLLBACK')
      } catch {
        /* ignore */
      }
      throw error
    }
  })
}

export async function consultarAdquiriente(tipoDocumento, numeroDocumento) {
  const identificationType = mapDocTypeToDian(tipoDocumento)
  const identificationNumber = String(numeroDocumento || '').replace(/\D/g, '')
  if (!identificationType || !identificationNumber) {
    throw Object.assign(new Error('tipoDocumento y numeroDocumento son obligatorios.'), {
      code: 'VALIDATION',
    })
  }
  const qs = new URLSearchParams({ identificationType, identificationNumber })
  const remote = await alanubeFetch(`/acquirer-info?${qs.toString()}`)
  if (!remote.ok) {
    const err = new Error(firstErrorMessage(remote.body) || `acquirer-info HTTP ${remote.status}`)
    err.code = extractErrorCodes(remote.body)[0] || 'ACQUIRER_INFO'
    err.status = remote.status
    throw err
  }
  return {
    name: remote.body?.name || remote.body?.receiverName || null,
    email: remote.body?.email || remote.body?.receiverEmail || null,
    identificationType,
    identificationNumber,
    raw: remote.body,
  }
}

function mapDocTypeToDian(tipo) {
  const t = String(tipo || '').trim().toUpperCase()
  const map = {
    RC: '11',
    TI: '12',
    CC: '13',
    TE: '21',
    CE: '22',
    NIT: '31',
    PP: '41',
    PA: '41',
    DIE: '42',
    PEP: '47',
    PPT: '48',
    NUIP: '50',
    NU: '91',
    '11': '11',
    '12': '12',
    '13': '13',
    '21': '21',
    '22': '22',
    '31': '31',
    '41': '41',
    '42': '42',
    '47': '47',
    '48': '48',
    '50': '50',
    '91': '91',
  }
  return map[t] || ''
}

function mapPaymentMethod(medioPago) {
  const m = String(medioPago || '').toLowerCase()
  if (m.includes('credito') || m === '2') return { type: '2', method: '10' }
  // Contado / efectivo / transferencia / tarjeta → contado
  return { type: '1', method: '10' }
}

/**
 * Emite FE con consecutivo atómico (BEGIN + FOR UPDATE).
 */
export async function emitirFacturaElectronica({
  clinicaId,
  usuarioId,
  pacienteId,
  historiaClinicaId = null,
  reciboCajaId = null,
  items = [],
  medioPago = 'contado',
  observaciones = '',
  customer = {},
  ripsCuv = null,
} = {}) {
  await ensureAlanubeSchema()
  const clinica = String(clinicaId || '').trim()
  const paciente = String(pacienteId || '').trim()
  if (!clinica || !paciente) {
    throw Object.assign(new Error('clinicaId y pacienteId son obligatorios.'), { code: 'VALIDATION' })
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw Object.assign(new Error('Debe enviar al menos un ítem.'), { code: 'VALIDATION' })
  }

  return withPgClientInteractive(async (client) => {
    await client.query('BEGIN')
    let reserved = null
    let facturaId = null
    try {
      const { rows: cfgRows } = await client.query(
        `SELECT * FROM clinica_alanube_config WHERE clinica_id::text = $1::text FOR UPDATE`,
        [clinica],
      )
      const cfg = cfgRows[0]
      if (!cfg?.alanube_company_id) {
        throw Object.assign(new Error('La clínica no tiene empresa Alanube registrada.'), {
          code: 'COMPANY_MISSING',
        })
      }
      if (esAmbienteProduccion()) {
        const prefijoCfg = String(cfg.prefijo_fe || '').trim().toUpperCase()
        if (prefijoCfg === 'SETP' || String(cfg.resolucion_numero || '').trim() === '18760000001') {
          throw Object.assign(
            new Error('No se puede emitir FEV de producción con la resolución Sandbox SETP.'),
            { code: 'SANDBOX_RESOLUTION' },
          )
        }
        if (ambienteDeConfig(cfg) === 'sandbox') {
          throw Object.assign(
            new Error('El emisor sigue registrado en Sandbox. Registre la compañía de producción antes de emitir.'),
            { code: 'SANDBOX_COMPANY' },
          )
        }
        if (
          esCompanyIdSandbox(cfg.alanube_company_id) ||
          (cfg.alanube_company_id_sandbox && cfg.alanube_company_id === cfg.alanube_company_id_sandbox)
        ) {
          throw Object.assign(
            new Error('El identificador de compañía Sandbox no puede emitir FEV de producción.'),
            { code: 'SANDBOX_COMPANY' },
          )
        }
        const technicalKey = String(cfg.technical_key || process.env.ALANUBE_TECHNICAL_KEY || '').trim()
        if (!technicalKey) {
          throw Object.assign(
            new Error('Falta la clave técnica de la resolución DIAN de producción.'),
            { code: 'TECHNICAL_KEY_MISSING' },
          )
        }
      }

      reserved = assertAndNextConsecutivo(cfg)
      await client.query(
        `UPDATE clinica_alanube_config
            SET consecutivo_actual = $2::int, updated_at = NOW()
          WHERE clinica_id::text = $1::text`,
        [clinica, reserved.numero],
      )

      const mapped = mapOdontologyItemsToAlanube(items, {
        serviciosSaludExcluidosIva: cfg.servicios_salud_excluidos_iva !== false,
      })
      const payment = mapPaymentMethod(medioPago)
      const notes = String(observaciones || '').trim()
        ? [String(observaciones).trim().slice(0, 5000)]
        : undefined

      const resolution = buildAlanubeResolution({
        ...cfg,
        prefijo_fe: reserved.prefijo || cfg.prefijo_fe,
        resolucion_numero: reserved.resolucion || cfg.resolucion_numero,
      })

      const payload = {
        documentType: '01',
        number: reserved.numero,
        note: notes,
        resolution,
        company: buildAlanubeInvoiceCompany(cfg),
        customer: buildAlanubeCustomer(customer),
        items: mapped.items,
        payments: [
          {
            paymentForm: String(payment.type),
            paymentMethod: String(payment.method),
          },
        ],
        totalAmounts: mapped.totalAmounts,
      }

      facturaId = randomUUID()
      const historiaUuid = isUuid(historiaClinicaId) ? String(historiaClinicaId) : null
      const reciboUuid = isUuid(reciboCajaId) ? String(reciboCajaId) : null
      // paciente_id: se acepta UUID de pacientes; si aún no está en espejo Postgres, falla con FK clara.
      await client.query(
        `INSERT INTO facturas_electronicas (
            id, clinica_id, paciente_id, historia_clinica_id, recibo_caja_id,
            prefijo, numero, estado, subtotal, total_iva, total,
            rips_cuv, payload_enviado, ambiente, created_at, updated_at
          ) VALUES (
            $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
            $6::text, $7::int, 'PENDING', $8::numeric, $9::numeric, $10::numeric,
            $11::text, $12::jsonb, $13::text, NOW(), NOW()
          )`,
        [
          facturaId,
          clinica,
          paciente,
          historiaUuid,
          reciboUuid,
          reserved.prefijo,
          reserved.numero,
          mapped.subtotal,
          mapped.totalIva,
          mapped.total,
          ripsCuv || null,
          JSON.stringify(payload),
          alanubeEnvActual(),
        ],
      )

      const idempotencyKey = randomUUID()
      const remote = await alanubeFetch('/invoices', {
        method: 'POST',
        body: payload,
        idempotencyKey,
      })

      if (!remote.ok) {
        const interpreted = interpretAlanubeInvoiceError(remote.body, remote.status)
        if (interpreted.action === 'SYNC_EXISTING') {
          const synced = await syncExistingByNumber(client, {
            clinicaId: clinica,
            companyId: cfg.alanube_company_id,
            prefijo: reserved.prefijo,
            numero: reserved.numero,
            facturaId,
            respuesta: remote.body,
          })
          await client.query('COMMIT')
          return { factura: synced, meta: mapped.meta, interpreted }
        }

        await client.query(
          `UPDATE facturas_electronicas
              SET estado = $2::text,
                  error_mensaje = $3::text,
                  respuesta_alanube = $4::jsonb,
                  updated_at = NOW()
            WHERE id::text = $1::text`,
          [
            facturaId,
            interpreted.estado,
            interpreted.message,
            JSON.stringify(remote.body ?? { status: remote.status }),
          ],
        )
        await client.query('COMMIT')
        if (interpreted.action === 'MARK_PROCESSING') {
          return {
            factura: await getFacturaById(client, facturaId),
            meta: mapped.meta,
            interpreted,
          }
        }
        const err = new Error(interpreted.message)
        err.code = interpreted.code
        err.facturaId = facturaId
        throw err
      }

      let remoteBody = remote.body
      let alanubeInvoiceId = extractAlanubeInvoiceId(remoteBody)
      // WAITING_RESPONSE, files.zip nulo/expirado o id solo en XML: hidratar con GET /invoices/:id
      if (alanubeInvoiceId && (shouldHydrateAlanubeInvoice(remoteBody) || !unwrapAlanubeInvoice(remoteBody).cufe)) {
        const hydrated = await alanubeFetch(
          `/invoices/${encodeURIComponent(alanubeInvoiceId)}`,
        )
        if (hydrated.ok && hydrated.body) {
          remoteBody = mergeAlanubeInvoiceBodies(remoteBody, hydrated.body)
          alanubeInvoiceId = extractAlanubeInvoiceId(remoteBody) || alanubeInvoiceId
        }
      }

      const files = extractAlanubeDocumentFiles(remoteBody)
      const invoiceDoc = unwrapAlanubeInvoice(remoteBody)
      const mappedState = mapRemoteInvoiceState(invoiceDoc)
      await client.query(
        `UPDATE facturas_electronicas
            SET alanube_invoice_id = $2::text,
                cufe = $3::text,
                estado = $4::text,
                estado_dian = $5::text,
                xml_url = COALESCE($6::text, xml_url),
                pdf_url = COALESCE($7::text, pdf_url),
                zip_url = $8::text,
                attached_document_url = COALESCE($9::text, attached_document_url),
                respuesta_alanube = $10::jsonb,
                error_mensaje = NULL,
                updated_at = NOW()
          WHERE id::text = $1::text`,
        [
          facturaId,
          alanubeInvoiceId,
          invoiceDoc.cufe || remoteBody?.cufe || null,
          mappedState.estado,
          mappedState.estado_dian,
          files.xml,
          files.pdf,
          files.zip,
          files.attachedDocument,
          JSON.stringify(remoteBody),
        ],
      )

      await client.query('COMMIT')
      return {
        factura: await getFacturaById(null, facturaId),
        meta: mapped.meta,
        alanube: remoteBody,
        reservedBy: usuarioId || null,
      }
    } catch (error) {
      try {
        await client.query('ROLLBACK')
      } catch {
        /* ignore */
      }
      throw error
    }
  })
}

async function getFacturaById(client, facturaId) {
  const run = async (c) => {
    const { rows } = await c.query(
      `SELECT * FROM facturas_electronicas WHERE id::text = $1::text LIMIT 1`,
      [String(facturaId)],
    )
    return rowFactura(rows[0] || null)
  }
  if (client) return run(client)
  return withPgClientInteractive(run)
}

async function syncExistingByNumber(client, { clinicaId, companyId, prefijo, numero, facturaId, respuesta }) {
  const qs = new URLSearchParams({
    company: String(companyId),
    limit: '20',
  })
  const list = await alanubeFetch(`/invoices?${qs.toString()}`)
  let match = null
  const rows = Array.isArray(list.body)
    ? list.body
    : list.body?.invoices || list.body?.data || []
  if (Array.isArray(rows)) {
    match = rows.find(
      (inv) =>
        Number(inv.number) === Number(numero) &&
        String(inv.prefix || inv.resolution?.prefix || '').toUpperCase() ===
          String(prefijo).toUpperCase(),
    )
  }

  const remote = match
    ? await alanubeFetch(`/invoices/${encodeURIComponent(match.id)}`)
    : { ok: false, body: respuesta }
  const body = remote.ok ? remote.body : match || respuesta
  const invoiceDoc = unwrapAlanubeInvoice(body)
  const mappedState = mapRemoteInvoiceState(invoiceDoc)
  const files = extractAlanubeDocumentFiles(body)

  await client.query(
    `UPDATE facturas_electronicas
        SET alanube_invoice_id = COALESCE($2::text, alanube_invoice_id),
            cufe = COALESCE($3::text, cufe),
            estado = $4::text,
            estado_dian = $5::text,
            xml_url = COALESCE($6::text, xml_url),
            pdf_url = COALESCE($7::text, pdf_url),
            zip_url = COALESCE($8::text, zip_url),
            attached_document_url = COALESCE($9::text, attached_document_url),
            respuesta_alanube = $10::jsonb,
            error_mensaje = NULL,
            updated_at = NOW()
      WHERE id::text = $1::text`,
    [
      facturaId,
      invoiceDoc.id || body?.id || null,
      invoiceDoc.cufe || body?.cufe || null,
      mappedState.estado === 'PROCESSING' || mappedState.estado === 'WAITING_RESPONSE'
        ? 'ACCEPTED'
        : mappedState.estado,
      mappedState.estado_dian || 'ACCEPTED',
      files.xml,
      files.pdf,
      files.zip,
      files.attachedDocument,
      JSON.stringify(body || { note: 'AEP6009 sync' }),
    ],
  )
  return getFacturaById(client, facturaId)
}

export async function listarFacturas(clinicaId, { pacienteId, estado, limit = 50 } = {}) {
  await ensureAlanubeSchema()
  return withPgClientInteractive(async (client) => {
    const params = [String(clinicaId)]
    let sql = `SELECT * FROM facturas_electronicas WHERE clinica_id::text = $1::text`
    if (esAmbienteProduccion()) {
      sql += ` AND COALESCE(ambiente, '') <> 'sandbox'
               AND UPPER(BTRIM(COALESCE(prefijo, ''))) <> 'SETP'`
    }
    if (pacienteId) {
      params.push(String(pacienteId))
      sql += ` AND paciente_id::text = $${params.length}::text`
    }
    if (estado) {
      params.push(String(estado))
      sql += ` AND estado = $${params.length}::text`
    }
    params.push(Math.min(Math.max(Number(limit) || 50, 1), 200))
    sql += ` ORDER BY created_at DESC LIMIT $${params.length}::int`
    const { rows } = await client.query(sql, params)
    return rows.map(rowFactura)
  })
}

export async function sincronizarFactura(clinicaId, facturaId) {
  await ensureAlanubeSchema()
  return withPgClientInteractive(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM facturas_electronicas
        WHERE id::text = $1::text AND clinica_id::text = $2::text
        LIMIT 1`,
      [String(facturaId), String(clinicaId)],
    )
    const local = rows[0]
    if (!local) {
      throw Object.assign(new Error('Factura no encontrada.'), { code: 'NOT_FOUND', status: 404 })
    }
    if (!local.alanube_invoice_id) {
      throw Object.assign(new Error('La factura no tiene alanube_invoice_id para sincronizar.'), {
        code: 'MISSING_REMOTE_ID',
      })
    }

    const remote = await alanubeFetch(`/invoices/${encodeURIComponent(local.alanube_invoice_id)}`)
    if (!remote.ok) {
      throw Object.assign(new Error(firstErrorMessage(remote.body) || 'No se pudo sincronizar.'), {
        code: extractErrorCodes(remote.body)[0] || 'SYNC_FAILED',
        status: remote.status,
      })
    }

    const doc = unwrapAlanubeInvoice(remote.body)
    const mappedState = mapRemoteInvoiceState(doc)
    const files = extractAlanubeDocumentFiles(remote.body)
    const govMsg = doc.governmentResponse?.message
      ? String(doc.governmentResponse.message)
      : null
    const govErrors = Array.isArray(doc.governmentResponse?.errorMessages)
      ? doc.governmentResponse.errorMessages.join(' | ')
      : null
    await client.query(
      `UPDATE facturas_electronicas
          SET cufe = COALESCE($2::text, cufe),
              estado = $3::text,
              estado_dian = $4::text,
              xml_url = COALESCE($5::text, xml_url),
              pdf_url = COALESCE($6::text, pdf_url),
              zip_url = $7::text,
              attached_document_url = COALESCE($8::text, attached_document_url),
              respuesta_alanube = $9::jsonb,
              error_mensaje = $10::text,
              updated_at = NOW()
        WHERE id::text = $1::text`,
      [
        local.id,
        doc.cufe || null,
        mappedState.estado,
        mappedState.estado_dian,
        files.xml,
        files.pdf,
        files.zip,
        files.attachedDocument,
        JSON.stringify(remote.body),
        mappedState.estado === 'REJECTED' || mappedState.estado === 'FAILED'
          ? [govMsg, govErrors].filter(Boolean).join(' — ') || null
          : null,
      ],
    )
    return getFacturaById(client, local.id)
  })
}

export async function emitirNotaCredito({ clinicaId, facturaId, motivo, items = [] } = {}) {
  await ensureAlanubeSchema()
  return withPgClientInteractive(async (client) => {
    const { rows } = await client.query(
      `SELECT f.*, c.alanube_company_id, c.prefijo_fe
         FROM facturas_electronicas f
         JOIN clinica_alanube_config c ON c.clinica_id = f.clinica_id
        WHERE f.id::text = $1::text AND f.clinica_id::text = $2::text
        LIMIT 1`,
      [String(facturaId), String(clinicaId)],
    )
    const factura = rows[0]
    if (!factura) {
      throw Object.assign(new Error('Factura no encontrada.'), { code: 'NOT_FOUND', status: 404 })
    }
    if (!factura.cufe) {
      throw Object.assign(new Error('La factura no tiene CUFE para referenciar la nota crédito.'), {
        code: 'MISSING_CUFE',
      })
    }

    const mapped = mapOdontologyItemsToAlanube(
      items.length
        ? items
        : [{ code: 'NC', description: motivo || 'Nota crédito', quantity: 1, unitPrice: Number(factura.total) || 0 }],
      { serviciosSaludExcluidosIva: true },
    )

    const payload = {
      documentType: '91',
      number: Number(factura.numero),
      conceptCode: '2',
      note: motivo ? [String(motivo).slice(0, 5000)] : undefined,
      associatedDocuments: [
        {
          date: (factura.created_at ? new Date(factura.created_at) : new Date())
            .toISOString()
            .slice(0, 10),
          documentType: '01',
          number: Number(factura.numero),
          prefix: factura.prefijo,
          uuid: factura.cufe,
        },
      ],
      company: { id: factura.alanube_company_id },
      customer: factura.payload_enviado?.customer || {
        identification: { type: '13', number: '0' },
        name: 'Paciente',
        legalOrganizationType: 'person',
      },
      items: mapped.items,
      totalAmounts: {
        grossTotal: mapped.subtotal,
        taxableAmount: mapped.subtotal,
        taxAmount: mapped.totalIva,
        payableAmount: mapped.total,
      },
    }

    const remote = await alanubeFetch('/credit-notes', {
      method: 'POST',
      body: payload,
      idempotencyKey: randomUUID(),
    })
    if (!remote.ok) {
      throw Object.assign(new Error(firstErrorMessage(remote.body) || 'Error al emitir nota crédito.'), {
        code: extractErrorCodes(remote.body)[0] || 'CREDIT_NOTE',
        status: remote.status,
        body: remote.body,
      })
    }

    return {
      creditNote: remote.body,
      facturaId: factura.id,
      cude: remote.body?.cude || null,
    }
  })
}

function unwrapAlanubeWebhookPayload(eventoPayload = {}) {
  const root = eventoPayload && typeof eventoPayload === 'object' ? eventoPayload : {}
  const data = root.data && typeof root.data === 'object' ? root.data : {}
  return {
    event: String(root.event || root.type || root.name || data.event || '').trim(),
    invoice: root.invoice || data.invoice || null,
    creditNote: root.creditNote || data.creditNote || null,
    company: root.company || data.company || null,
    root,
  }
}

/**
 * Webhook público idempotente: invoices.emissionFinished / creditNotes.emissionFinished /
 * general.governmentStatusChanged.
 */
export async function procesarWebhook(eventoPayload = {}) {
  await ensureAlanubeSchema()
  const unpacked = unwrapAlanubeWebhookPayload(eventoPayload)
  const invoice = unpacked.invoice
  const creditNote = unpacked.creditNote

  if (invoice) {
    return applyDocumentWebhook('invoice', invoice, eventoPayload)
  }
  if (creditNote) {
    return applyDocumentWebhook('credit-note', creditNote, eventoPayload)
  }

  const eventName = unpacked.event.toLowerCase()
  if (
    unpacked.company ||
    eventName.includes('governmentstatuschanged') ||
    eventName.includes('government_status')
  ) {
    return applyCompanyGovernmentWebhook(unpacked.company || unpacked.root)
  }

  // Algunos providers envían el documento en la raíz
  if (unpacked.root.id && (unpacked.root.cufe || unpacked.root.type === 'invoice')) {
    return applyDocumentWebhook('invoice', unpacked.root, eventoPayload)
  }

  return { applied: false, reason: 'unknown_event' }
}

async function applyCompanyGovernmentWebhook(company) {
  const companyId = String(company?.id || company?.companyId || '').trim()
  if (!companyId) return { applied: false, reason: 'company_id_missing' }
  const govRaw = company.governmentStatus
  const gov = String(
    (typeof govRaw === 'object' && govRaw ? govRaw.status || govRaw.code : govRaw) ||
      company.status ||
      '',
  ).toUpperCase()
  let companyStatus = null
  if (gov === 'AUTHORIZED' || gov === 'ACTIVE' || gov === 'ACCEPTED') companyStatus = 'ACTIVE'
  else if (gov === 'SUSPENDED' || gov === 'INACTIVE') companyStatus = 'SUSPENDED'

  return withPgClientInteractive(async (client) => {
    const { rows } = await client.query(
      `SELECT clinica_id, company_status FROM clinica_alanube_config
        WHERE alanube_company_id::text = $1::text LIMIT 1`,
      [companyId],
    )
    const local = rows[0]
    if (!local) return { applied: false, reason: 'company_not_found', companyId }
    if (!companyStatus || String(local.company_status) === companyStatus) {
      return { applied: false, reason: 'idempotent_skip', companyId, companyStatus: local.company_status }
    }
    await client.query(
      `UPDATE clinica_alanube_config
          SET company_status = $2::text, updated_at = NOW()
        WHERE alanube_company_id::text = $1::text`,
      [companyId, companyStatus],
    )
    return { applied: true, companyId, companyStatus }
  })
}

async function applyDocumentWebhook(kind, doc, rawPayload) {
  const remoteId = String(doc.id || '').trim()
  const cufeOrCude = String(doc.cufe || doc.cude || '').trim() || null
  const mappedState = mapRemoteInvoiceState(doc)
  const files = extractAlanubeDocumentFiles({ ...doc, files: doc.files || rawPayload?.files })

  return withPgClientInteractive(async (client) => {
    let local = null
    if (remoteId) {
      const byRemote = await client.query(
        `SELECT * FROM facturas_electronicas WHERE alanube_invoice_id::text = $1::text LIMIT 1`,
        [remoteId],
      )
      local = byRemote.rows[0] || null
    }
    if (!local && cufeOrCude && kind === 'invoice') {
      const byCufe = await client.query(
        `SELECT * FROM facturas_electronicas WHERE cufe::text = $1::text LIMIT 1`,
        [cufeOrCude],
      )
      local = byCufe.rows[0] || null
    }

    if (!local) {
      return { applied: false, reason: 'factura_not_found', kind, remoteId }
    }

    const incoming = {
      estado: mappedState.estado,
      estado_dian: mappedState.estado_dian,
      cufe: kind === 'invoice' ? cufeOrCude : local.cufe,
    }
    const filesChanged =
      (files.xml && files.xml !== local.xml_url) ||
      (files.zip && files.zip !== local.zip_url) ||
      (files.attachedDocument && files.attachedDocument !== local.attached_document_url)
    if (!shouldApplyWebhookUpdate(local, incoming) && !filesChanged) {
      return { applied: false, reason: 'idempotent_skip', facturaId: local.id }
    }

    await client.query(
      `UPDATE facturas_electronicas
          SET cufe = COALESCE($2::text, cufe),
              estado = $3::text,
              estado_dian = $4::text,
              xml_url = COALESCE($5::text, xml_url),
              pdf_url = COALESCE($6::text, pdf_url),
              zip_url = COALESCE($7::text, zip_url),
              attached_document_url = COALESCE($8::text, attached_document_url),
              respuesta_alanube = $9::jsonb,
              error_mensaje = NULL,
              updated_at = NOW()
        WHERE id::text = $1::text`,
      [
        local.id,
        incoming.cufe,
        incoming.estado,
        incoming.estado_dian,
        files.xml,
        files.pdf,
        files.zip,
        files.attachedDocument,
        JSON.stringify({ webhook: kind, ...(rawPayload || {}), document: doc }),
      ],
    )

    return {
      applied: true,
      facturaId: local.id,
      estado: incoming.estado,
      idempotentState: !shouldApplyWebhookUpdate(local, incoming),
    }
  })
}

function headerValueFromReq(req, headerName) {
  if (!req) return ''
  if (typeof req.get === 'function') {
    const fromGet = req.get(headerName)
    if (fromGet) return String(fromGet)
  }
  const headers = req.headers || {}
  const direct = headers[headerName] || headers[String(headerName).toLowerCase()]
  if (Array.isArray(direct)) return String(direct[0] || '')
  return String(direct || '')
}

function secretsMatch(received, expected) {
  const left = createHash('sha256').update(String(received || '')).digest()
  const right = createHash('sha256').update(String(expected || '')).digest()
  return timingSafeEqual(left, right)
}

export function verifyWebhookSecret(req) {
  const { webhookHeaderName, webhookHeaderValue } = getAlanubeWebhookAuthConfig()
  if (!webhookHeaderValue) return true
  const received =
    headerValueFromReq(req, webhookHeaderName) ||
    headerValueFromReq(req, 'x-api-key') ||
    headerValueFromReq(req, 'x-webhook-secret')
  if (!received) return false
  return secretsMatch(received, webhookHeaderValue)
}
