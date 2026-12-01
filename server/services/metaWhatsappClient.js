/**
 * Meta Cloud API — envío multi-tenant.
 * Prioridad: credenciales propias de la clínica → línea plataforma (.env) → DRY_RUN.
 * DRY_RUN: sin excepción si faltan credenciales en desarrollo o WHATSAPP_DRY_RUN=1.
 */
import { config } from '../config.js'
import { decryptSecret } from '../utils/tokenEncryption.js'
import {
  ensureWhatsappClinicSchema,
  getClinicWhatsappRow,
  markClinicOwnTokenExpired,
} from './whatsappClinicStore.js'

const GRAPH_VERSION_DEFAULT = 'v26.0'
const LOG_PREFIX = '[MetaWhatsApp]'

/**
 * Celular E.164 en dígitos (sin +). Celular CO de 10 dígitos que empieza en 3 → 57…
 */
export function normalizeMetaRecipient(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.length === 10 && digits.startsWith('3')) return `57${digits}`
  if (digits.startsWith('57') && digits.length >= 12) return digits
  return digits
}

/**
 * Destinatario válido para Cloud API (mín. celular CO E.164 de 12 dígitos).
 * Números inválidos/cortos → omitir envío sin debitar créditos.
 */
export function isValidWhatsappRecipient(raw) {
  const phone = normalizeMetaRecipient(raw)
  if (!phone) return false
  if (phone.startsWith('57') && phone.length === 12 && phone[2] === '3') return true
  // Otros países E.164: 8–15 dígitos totales.
  return phone.length >= 10 && phone.length <= 15
}

/** https://wa.me/<digitos> o cadena vacía. */
export function buildClinicWaMeUrl(contactPhone) {
  const phone = normalizeMetaRecipient(contactPhone)
  if (!phone || phone.length < 10) return ''
  return `https://wa.me/${phone}`
}

/**
 * Pie de mensaje con nombre de clínica/odontólogo + enlace directo wa.me.
 */
export function buildClinicContactFooter({ clinicName, dentistName, contactPhone } = {}) {
  const name =
    String(clinicName || '').trim() ||
    String(dentistName || '').trim() ||
    ''
  const waMe = buildClinicWaMeUrl(contactPhone)
  if (!name && !waMe) return ''
  const lines = []
  if (name) lines.push(`— ${name}`)
  if (waMe) lines.push(`Escríbanos directo: ${waMe}`)
  return lines.join('\n')
}

export function appendClinicContactFooter(body, ctx = {}) {
  const text = String(body || '').trim()
  const footer = buildClinicContactFooter(ctx)
  if (!footer) return text
  if (!text) return footer
  if (text.includes(footer) || (ctx.contactPhone && text.includes(`wa.me/${normalizeMetaRecipient(ctx.contactPhone)}`))) {
    return text
  }
  return `${text}\n\n${footer}`
}

function forceDryRunEnv() {
  const raw = String(process.env.WHATSAPP_DRY_RUN ?? '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'yes'
}

function isDevEnv() {
  return process.env.NODE_ENV !== 'production' && process.env.RENDER !== 'true'
}

export function getPlatformMetaCredentials() {
  const phoneNumberId = String(
    process.env.WHATSAPP_PHONE_NUMBER_ID ||
      config.metaWhatsapp?.phoneNumberId ||
      process.env.META_WHATSAPP_PHONE_NUMBER_ID ||
      '',
  ).trim()
  const accessToken = String(
    process.env.WHATSAPP_ACCESS_TOKEN ||
      config.metaWhatsapp?.accessToken ||
      process.env.META_WHATSAPP_TOKEN ||
      '',
  ).trim()
  const wabaId = String(
    process.env.WHATSAPP_WABA_ID ||
      config.metaWhatsapp?.wabaId ||
      process.env.META_WHATSAPP_WABA_ID ||
      '',
  ).trim()
  return { phoneNumberId, accessToken, wabaId }
}

export function isPlatformMetaConfigured() {
  const { phoneNumberId, accessToken } = getPlatformMetaCredentials()
  return Boolean(phoneNumberId && accessToken)
}

export function resolveGraphApiVersion() {
  return String(
    process.env.META_GRAPH_VERSION ||
      process.env.META_GRAPH_API_VERSION ||
      config.metaWhatsapp?.graphVersion ||
      GRAPH_VERSION_DEFAULT,
  ).replace(/^\/+|\/+$/g, '')
}

/**
 * Meta 401 u OAuth code 190 = token inválido/vencido.
 */
export function isMetaAuthFailure(result) {
  if (!result || result.ok) return false
  const code = result.code != null ? Number(result.code) : null
  return result.status === 401 || code === 190
}

/** Modo de envío con credenciales globales del servidor (.env). */
export function getPlatformSendMode() {
  const platform = getPlatformMetaCredentials()
  if (!platform.phoneNumberId || !platform.accessToken) return null
  return {
    dryRun: false,
    phoneNumberId: platform.phoneNumberId,
    accessTokenPlain: platform.accessToken,
    source: 'platform',
  }
}

/**
 * @param {object|null} row fila clinicas WhatsApp
 */
export function resolveSendMode(row) {
  if (forceDryRunEnv()) {
    return { dryRun: true, reason: 'WHATSAPP_DRY_RUN', source: 'dry_run' }
  }

  const clinicPhoneNumberId = String(row?.whatsapp_phone_number_id || '').trim()
  const tokenEnc = String(row?.whatsapp_access_token || '').trim()
  const clinicConnected = row?.whatsapp_connected === true
  const tokenExpired =
    String(row?.whatsapp_token_status || '')
      .trim()
      .toLowerCase() === 'expired'

  // Credenciales propias de la clínica (prioridad si está conectada y no vencida).
  if (!tokenExpired && clinicConnected && clinicPhoneNumberId && tokenEnc) {
    return {
      dryRun: false,
      phoneNumberId: clinicPhoneNumberId,
      tokenEnc,
      source: 'clinic',
    }
  }

  // Respaldo: línea Cloud API de la plataforma (env).
  const platformMode = getPlatformSendMode()
  if (platformMode) return platformMode

  // Clínica desconectada / token vencido y sin línea plataforma.
  if (tokenExpired) {
    return { dryRun: true, reason: 'clinic_token_expired', source: 'dry_run' }
  }
  if (!clinicConnected && (clinicPhoneNumberId || tokenEnc)) {
    return { dryRun: true, reason: 'whatsapp_connected=false', source: 'dry_run' }
  }

  if (isDevEnv()) {
    return { dryRun: true, reason: 'missing_credentials_dev', source: 'dry_run' }
  }
  return { dryRun: true, reason: 'missing_credentials', source: 'dry_run' }
}

function decryptClinicToken(tokenEnc) {
  try {
    return decryptSecret(tokenEnc)
  } catch (error) {
    const fallback = String(
      getPlatformMetaCredentials().accessToken ||
        config.metaWhatsapp?.accessToken ||
        process.env.META_WHATSAPP_TOKEN ||
        '',
    ).trim()
    if (fallback) return fallback
    throw error
  }
}

async function resolveAccessToken(mode) {
  if (mode?.accessTokenPlain) return String(mode.accessTokenPlain).trim()
  if (mode?.tokenEnc) return decryptClinicToken(mode.tokenEnc)
  throw new Error('Sin access token Meta para enviar.')
}

function graphMessagesUrl(phoneNumberId) {
  const version = resolveGraphApiVersion()
  return `https://graph.facebook.com/${version}/${encodeURIComponent(phoneNumberId)}/messages`
}

async function postGraphMessage({ phoneNumberId, accessToken, payload, fetchImpl }) {
  const response = await fetchImpl(graphMessagesUrl(phoneNumberId), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  })
  const raw = await response.json().catch(() => ({}))
  if (!response.ok) {
    const err = raw && typeof raw === 'object' ? raw.error || {} : {}
    return {
      ok: false,
      status: response.status,
      error: String(err.message || `Meta HTTP ${response.status}`),
      code: err.code,
      raw,
    }
  }
  const messageId =
    raw && Array.isArray(raw.messages) && raw.messages[0]?.id ? String(raw.messages[0].id) : null
  return { ok: true, status: response.status, messageId, raw }
}

/**
 * Envía con credenciales del modo actual; si la clínica falla por 401/190,
 * desactiva ese token y reintenta una vez con la línea plataforma.
 */
async function postGraphMessageWithClinicAuthFallback({
  clinicId,
  mode,
  payload,
  fetchImpl,
  kind,
}) {
  const accessToken = await resolveAccessToken(mode)
  const primary = await postGraphMessage({
    phoneNumberId: mode.phoneNumberId,
    accessToken,
    payload,
    fetchImpl,
  })

  if (primary.ok || mode.source !== 'clinic' || !isMetaAuthFailure(primary)) {
    return {
      ...primary,
      source: mode.source,
      fellBackFromClinic: false,
    }
  }

  console.warn(LOG_PREFIX, `${kind} clinic token auth failed; falling back to platform`, {
    clinicId,
    status: primary.status,
    code: primary.code,
  })

  void markClinicOwnTokenExpired(clinicId, {
    httpStatus: primary.status,
    code: primary.code,
  }).catch(() => undefined)

  const platformMode = getPlatformSendMode()
  if (!platformMode) {
    return {
      ...primary,
      source: mode.source,
      fellBackFromClinic: false,
    }
  }

  const retry = await postGraphMessage({
    phoneNumberId: platformMode.phoneNumberId,
    accessToken: platformMode.accessTokenPlain,
    payload,
    fetchImpl,
  })
  if (retry.ok) {
    console.info(LOG_PREFIX, `${kind} recovered via platform after clinic auth failure`, {
      clinicId,
      messageId: retry.messageId,
    })
  }
  return {
    ...retry,
    source: 'platform',
    fellBackFromClinic: true,
    clinicAuthError: { status: primary.status, code: primary.code },
  }
}

async function loadClinicCredentials(clinicId) {
  await ensureWhatsappClinicSchema()
  const row = await getClinicWhatsappRow(clinicId)
  if (!row) {
    // Sin fila de clínica: aún se puede enviar con la línea plataforma.
    return { row: null, mode: resolveSendMode(null) }
  }
  return { row, mode: resolveSendMode(row) }
}

function logDryRun(kind, meta) {
  console.info(
    LOG_PREFIX,
    'DRY_RUN',
    JSON.stringify({
      kind,
      clinicId: meta.clinicId,
      to: meta.to ? `${String(meta.to).slice(0, 4)}…${String(meta.to).slice(-2)}` : null,
      templateName: meta.templateName || undefined,
      reason: meta.reason,
      source: meta.source,
    }),
  )
}

/**
 * Envía plantilla HSM (recordatorios / inasistencias).
 * @param {{ clinicId: string, toPhone: string, templateName: string, languageCode?: string, components?: object[] }} args
 */
export async function sendTemplateMessage(
  { clinicId, toPhone, templateName, languageCode = 'es', components = [] },
  deps = {},
) {
  const fetchImpl = deps.fetch || globalThis.fetch
  const to = normalizeMetaRecipient(toPhone)
  if (!to) {
    return { ok: false, status: 400, error: 'Número de destino inválido.', dryRun: false }
  }
  if (!templateName) {
    return { ok: false, status: 400, error: 'templateName requerido.', dryRun: false }
  }

  const { mode } = deps.credentials
    ? { mode: deps.credentials }
    : await loadClinicCredentials(clinicId)

  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: {
      name: String(templateName),
      language: { code: languageCode || 'es' },
      ...(Array.isArray(components) && components.length ? { components } : {}),
    },
  }

  if (mode.dryRun) {
    logDryRun('template', {
      clinicId,
      to,
      templateName,
      reason: mode.reason,
      source: mode.source,
    })
    return {
      ok: true,
      dryRun: true,
      reason: mode.reason,
      source: mode.source,
      to,
      templateName,
      messageId: `dryrun-tpl-${Date.now()}`,
    }
  }

  let accessToken
  try {
    accessToken = await resolveAccessToken(mode)
  } catch (error) {
    if (isDevEnv()) {
      logDryRun('template', {
        clinicId,
        to,
        templateName,
        reason: 'decrypt_failed_dev',
        source: mode.source,
      })
      return {
        ok: true,
        dryRun: true,
        reason: 'decrypt_failed_dev',
        to,
        templateName,
        messageId: `dryrun-tpl-${Date.now()}`,
      }
    }
    return {
      ok: false,
      status: 500,
      error: error instanceof Error ? error.message : 'No se pudo obtener el token WhatsApp.',
      dryRun: false,
    }
  }

  try {
    const result = await postGraphMessageWithClinicAuthFallback({
      clinicId,
      mode: { ...mode, accessTokenPlain: accessToken },
      payload,
      fetchImpl,
      kind: 'template',
    })
    if (!result.ok) {
      console.error(LOG_PREFIX, 'template rejected', {
        clinicId,
        templateName,
        status: result.status,
        code: result.code,
        source: result.source || mode.source,
        fellBackFromClinic: result.fellBackFromClinic === true,
      })
    }
    return { ...result, dryRun: false, to, templateName }
  } catch (error) {
    console.error(LOG_PREFIX, 'template network', error instanceof Error ? error.message : error)
    return {
      ok: false,
      status: 502,
      error: 'No se pudo contactar Graph API.',
      dryRun: false,
    }
  }
}

/**
 * Envía mensaje interactivo (botones / lista) dentro de la ventana 24h.
 * @param {{ clinicId: string, toPhone: string, interactivePayload: object }} args
 */
export async function sendInteractiveMessage(
  { clinicId, toPhone, interactivePayload },
  deps = {},
) {
  const fetchImpl = deps.fetch || globalThis.fetch
  const to = normalizeMetaRecipient(toPhone)
  if (!to) {
    return { ok: false, status: 400, error: 'Número de destino inválido.', dryRun: false }
  }
  if (!interactivePayload || typeof interactivePayload !== 'object') {
    return { ok: false, status: 400, error: 'interactivePayload requerido.', dryRun: false }
  }

  const { mode } = deps.credentials
    ? { mode: deps.credentials }
    : await loadClinicCredentials(clinicId)

  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: interactivePayload,
  }

  if (mode.dryRun) {
    logDryRun('interactive', {
      clinicId,
      to,
      reason: mode.reason,
      source: mode.source,
    })
    return {
      ok: true,
      dryRun: true,
      reason: mode.reason,
      source: mode.source,
      to,
      messageId: `dryrun-int-${Date.now()}`,
    }
  }

  let accessToken
  try {
    accessToken = await resolveAccessToken(mode)
  } catch (error) {
    if (isDevEnv()) {
      logDryRun('interactive', { clinicId, to, reason: 'decrypt_failed_dev', source: mode.source })
      return {
        ok: true,
        dryRun: true,
        reason: 'decrypt_failed_dev',
        to,
        messageId: `dryrun-int-${Date.now()}`,
      }
    }
    return {
      ok: false,
      status: 500,
      error: error instanceof Error ? error.message : 'No se pudo obtener el token WhatsApp.',
      dryRun: false,
    }
  }

  try {
    const result = await postGraphMessageWithClinicAuthFallback({
      clinicId,
      mode: { ...mode, accessTokenPlain: accessToken },
      payload,
      fetchImpl,
      kind: 'interactive',
    })
    return { ...result, dryRun: false, to }
  } catch (error) {
    console.error(LOG_PREFIX, 'interactive network', error instanceof Error ? error.message : error)
    return {
      ok: false,
      status: 502,
      error: 'No se pudo contactar Graph API.',
      dryRun: false,
    }
  }
}

/**
 * Estado de variables plataforma para SuperAdmin (nunca expone el token).
 */
export function getPlatformMetaConfigStatus() {
  const { phoneNumberId, accessToken, wabaId } = getPlatformMetaCredentials()
  return {
    phoneNumberIdConfigured: Boolean(phoneNumberId),
    wabaIdConfigured: Boolean(wabaId),
    accessTokenConfigured: Boolean(accessToken),
    phoneNumberId: phoneNumberId || null,
    wabaId: wabaId || null,
    graphVersion: resolveGraphApiVersion(),
    configured: Boolean(phoneNumberId && accessToken),
  }
}

/**
 * GET Graph API /{phone-number-id} — valida token sin enviar mensajes.
 * No registra ni devuelve el access token.
 */
export async function verifyPlatformMetaApi(deps = {}) {
  const fetchImpl = deps.fetch || globalThis.fetch
  const status = getPlatformMetaConfigStatus()
  if (!status.configured) {
    return {
      ok: false,
      configured: false,
      health: 'pendiente',
      httpStatus: 0,
      code: null,
      latencyMs: 0,
      phoneNumberId: status.phoneNumberId,
      wabaId: status.wabaId,
      displayPhoneNumber: null,
      verifiedName: null,
      graphVersion: status.graphVersion,
      message:
        'Faltan WHATSAPP_PHONE_NUMBER_ID o WHATSAPP_ACCESS_TOKEN en el servidor.',
    }
  }

  const version = status.graphVersion
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(status.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`
  const started = Date.now()
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${getPlatformMetaCredentials().accessToken}`,
      },
      signal: AbortSignal.timeout(15_000),
    })
    const latencyMs = Date.now() - started
    const raw = await response.json().catch(() => ({}))
    const err = raw && typeof raw === 'object' ? raw.error || {} : {}
    const code = err.code != null ? Number(err.code) : null
    if (!response.ok) {
      const errMsg = String(err.message || `Meta HTTP ${response.status}`)
      return {
        ok: false,
        configured: true,
        health: 'caido',
        httpStatus: response.status,
        code,
        latencyMs,
        phoneNumberId: status.phoneNumberId,
        wabaId: status.wabaId,
        displayPhoneNumber: null,
        verifiedName: null,
        graphVersion: version,
        message:
          code != null
            ? `Error ${response.status} / code ${code}: ${errMsg}`
            : `Error ${response.status}: ${errMsg}`,
      }
    }
    return {
      ok: true,
      configured: true,
      health: 'operativo',
      httpStatus: response.status,
      code: null,
      latencyMs,
      phoneNumberId: status.phoneNumberId,
      wabaId: status.wabaId,
      displayPhoneNumber: raw?.display_phone_number
        ? String(raw.display_phone_number)
        : null,
      verifiedName: raw?.verified_name ? String(raw.verified_name) : null,
      graphVersion: version,
      message: 'Operativo: el token de Meta responde para el Phone Number ID configurado.',
    }
  } catch (error) {
    const latencyMs = Date.now() - started
    return {
      ok: false,
      configured: true,
      health: 'caido',
      httpStatus: 0,
      code: null,
      latencyMs,
      phoneNumberId: status.phoneNumberId,
      wabaId: status.wabaId,
      displayPhoneNumber: null,
      verifiedName: null,
      graphVersion: version,
      message:
        error instanceof Error
          ? `No se pudo contactar Graph API: ${error.message}`
          : 'No se pudo contactar Graph API.',
    }
  }
}

/**
 * Suscribe la app Meta del token al WABA (webhook entrante).
 * No registra el access token en logs.
 * @param {{ wabaId: string, accessToken: string }} args
 */
export async function subscribeWabaApp({ wabaId, accessToken }, deps = {}) {
  const waba = String(wabaId || '').trim()
  const token = String(accessToken || '').trim()
  if (!waba || !token) {
    return { ok: false, skipped: true, code: 'MISSING_WABA_OR_TOKEN' }
  }

  const version = resolveGraphApiVersion()
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(waba)}/subscribed_apps`
  const fetchImpl = deps.fetch || globalThis.fetch

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(20_000),
    })
    const raw = await response.json().catch(() => ({}))
    if (!response.ok) {
      const err = raw && typeof raw === 'object' ? raw.error || {} : {}
      console.warn(LOG_PREFIX, 'subscribed_apps rejected', {
        wabaId: waba,
        status: response.status,
        code: err.code ?? null,
      })
      return {
        ok: false,
        skipped: false,
        status: response.status,
        success: false,
        error: String(err.message || `Meta HTTP ${response.status}`),
        code: err.code,
      }
    }
    console.info(LOG_PREFIX, 'subscribed_apps OK', {
      wabaId: waba,
      success: raw?.success === true,
    })
    return {
      ok: true,
      skipped: false,
      status: response.status,
      success: raw?.success === true,
    }
  } catch (error) {
    console.warn(
      LOG_PREFIX,
      'subscribed_apps network',
      error instanceof Error ? error.message : error,
    )
    return {
      ok: false,
      skipped: false,
      status: 502,
      success: false,
      error: 'No se pudo contactar Graph API para subscribed_apps.',
    }
  }
}

/** Texto libre dentro de ventana abierta (confirmaciones cortas). */
export async function sendTextMessage(
  { clinicId, toPhone, body, clinicContext, appendClinicFooter = true },
  deps = {},
) {
  const fetchImpl = deps.fetch || globalThis.fetch
  const to = normalizeMetaRecipient(toPhone)
  let text = String(body || '').trim()
  if (clinicContext && typeof clinicContext === 'object') {
    text = appendClinicContactFooter(text, clinicContext)
  }
  if (!to || !text) {
    return { ok: false, status: 400, error: 'toPhone y body requeridos.', dryRun: false }
  }

  const { mode, row } = deps.credentials
    ? { mode: deps.credentials, row: deps.clinicRow || null }
    : await loadClinicCredentials(clinicId)

  // Pie clínica/wa.me opcional (omitir si el body ya es el footer de seguimiento).
  if (appendClinicFooter !== false && !clinicContext && row) {
    text = appendClinicContactFooter(text, {
      clinicName: row.nombre,
      contactPhone: row.whatsapp_contact_phone,
    })
  }

  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { preview_url: true, body: text.slice(0, 4096) },
  }

  if (mode.dryRun) {
    logDryRun('text', { clinicId, to, reason: mode.reason, source: mode.source })
    return {
      ok: true,
      dryRun: true,
      reason: mode.reason,
      source: mode.source,
      to,
      messageId: `dryrun-txt-${Date.now()}`,
    }
  }

  let accessToken
  try {
    accessToken = await resolveAccessToken(mode)
  } catch (error) {
    if (isDevEnv()) {
      return {
        ok: true,
        dryRun: true,
        reason: 'decrypt_failed_dev',
        to,
        messageId: `dryrun-txt-${Date.now()}`,
      }
    }
    return {
      ok: false,
      status: 500,
      error: error instanceof Error ? error.message : 'No se pudo obtener el token WhatsApp.',
      dryRun: false,
    }
  }

  try {
    const result = await postGraphMessageWithClinicAuthFallback({
      clinicId,
      mode: { ...mode, accessTokenPlain: accessToken },
      payload,
      fetchImpl,
      kind: 'text',
    })
    return { ...result, dryRun: false, to }
  } catch (error) {
    return {
      ok: false,
      status: 502,
      error: 'No se pudo contactar Graph API.',
      dryRun: false,
    }
  }
}
