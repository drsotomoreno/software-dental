/**
 * OAuth 2.0 Google Drive por clínica (scope drive.file).
 * Solo dueño/admin conecta el Gmail; refresh_token se cifra en reposo.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { google } from 'googleapis'
import { CANONICAL_PRODUCTION_ORIGIN, config, resolveAppPublicUrl } from '../config.js'
import {
  clinicKeyInScope,
  clinicSyncAliasIds,
  SUPERADMIN_SYNC_EMAIL,
} from '../../shared/clinicalSyncScope.js'
import { decryptSecret, encryptSecret } from '../utils/tokenEncryption.js'
import {
  clearClinicGoogleDriveConnection,
  ensureClinicGoogleDriveSchema,
  findClinicGoogleDriveRecordAmong,
  findSoleConnectedGoogleDriveRecord,
  getClinicGoogleDriveRecord,
  getClinicGoogleDriveStatus,
  saveClinicGoogleDriveConnection,
} from './clinicGoogleDriveStore.js'

const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file'
const USERINFO_EMAIL_SCOPE = 'https://www.googleapis.com/auth/userinfo.email'
const SCOPES = [DRIVE_FILE_SCOPE, USERINFO_EMAIL_SCOPE]
const STATE_TTL_MS = 15 * 60 * 1000
const FOLDER_MIME = 'application/vnd.google-apps.folder'

/** Código HTTP/API cuando el refresh_token de Google ya no es válido. */
export const GOOGLE_DRIVE_RECONNECT_REQUIRED = 'GOOGLE_DRIVE_RECONNECT_REQUIRED'

/** Parámetros OAuth que fuerzan un refresh_token nuevo en cada consentimiento. */
export const GOOGLE_DRIVE_AUTH_URL_OPTIONS = Object.freeze({
  access_type: 'offline',
  prompt: 'consent',
  include_granted_scopes: true,
})

export class GoogleDriveReconnectRequiredError extends Error {
  constructor(
    message = 'La integración de Google Drive expiró o fue revocada. Reconecte la cuenta en Perfil.',
  ) {
    super(message)
    this.name = 'GoogleDriveReconnectRequiredError'
    this.code = GOOGLE_DRIVE_RECONNECT_REQUIRED
    this.status = 401
  }
}

/**
 * Detecta invalid_grant / 401 Unauthorized de Google OAuth o Drive API.
 * @param {unknown} error
 */
export function isGoogleDriveAuthFailure(error) {
  if (!error || typeof error !== 'object') return false
  if (error instanceof GoogleDriveReconnectRequiredError) return true
  if (error.code === GOOGLE_DRIVE_RECONNECT_REQUIRED) return true

  const status = Number(error?.response?.status || error?.status || 0)
  const dataError = error?.response?.data?.error
  const dataErrorCode =
    typeof dataError === 'object' && dataError
      ? String(dataError.error || dataError.status || dataError.code || '')
      : String(dataError || '')
  const message = String(error?.message || '').toLowerCase()
  const reason = String(
    error?.errors?.[0]?.reason ||
      (typeof dataError === 'object' ? dataError?.errors?.[0]?.reason : '') ||
      '',
  ).toLowerCase()

  if (dataErrorCode === 'invalid_grant' || reason === 'invalid_grant') return true
  if (message.includes('invalid_grant')) return true
  if (status === 401) return true
  if (
    status === 400 &&
    (dataErrorCode === 'invalid_grant' || message.includes('invalid_grant'))
  ) {
    return true
  }
  return false
}

export function isGoogleDriveReconnectRequiredError(error) {
  return (
    Boolean(error) &&
    (error instanceof GoogleDriveReconnectRequiredError ||
      error?.code === GOOGLE_DRIVE_RECONNECT_REQUIRED)
  )
}

/**
 * Limpia tokens inválidos en Postgres/JSON y marca Drive desconectado.
 * @param {string} clinicId
 * @param {unknown} [cause]
 */
export async function markClinicGoogleDriveReconnectRequired(clinicId, cause) {
  const id = String(clinicId || '').trim()
  if (id) {
    try {
      await clearClinicGoogleDriveConnection(id)
    } catch (clearError) {
      console.warn(
        '[google-drive] No se pudo limpiar tokens inválidos:',
        clearError instanceof Error ? clearError.message : clearError,
      )
    }
  }
  const detail =
    cause instanceof Error
      ? cause.message
      : typeof cause === 'string'
        ? cause
        : ''
  const err = new GoogleDriveReconnectRequiredError(
    detail && /invalid_grant|unauthorized|401/i.test(detail)
      ? 'Google rechazó el token de Drive (invalid_grant/401). Reconecte Google Drive para continuar.'
      : undefined,
  )
  if (cause) err.cause = cause
  throw err
}

function normalizeRole(rol) {
  const value = String(rol ?? '')
    .trim()
    .toLowerCase()
  if (
    value === 'administrador' ||
    value === 'admin_clinica' ||
    value === 'titular' ||
    value === 'admin'
  ) {
    return 'admin'
  }
  return value
}

function normalizeEmail(email) {
  return String(email ?? '')
    .trim()
    .toLowerCase()
}

/** God Mode Drive: solo la cuenta maestra (no un rol local inventado). */
export function isGoogleDriveSuperAdmin(user) {
  return normalizeEmail(user?.email) === SUPERADMIN_SYNC_EMAIL
}

/**
 * Quién puede vincular/desvincular Drive:
 * - Dueño o admin de la clínica
 * - Superadmin maestro (cualquier clínica)
 */
export function canManageClinicGoogleDrive(user) {
  if (!user || typeof user !== 'object') return false
  if (isGoogleDriveSuperAdmin(user)) return true
  const clinicId = String(user.clinicId || user.id || '').trim()
  if (!clinicId) return false
  const isOwner = String(user.id) === clinicId
  const role = normalizeRole(user.rol)
  return isOwner || role === 'admin'
}

export function canonicalClinicIdOf(user) {
  return clinicSyncAliasIds(user).canonical
}

function asCanonicalClinicId(raw) {
  const value = String(raw || '').trim()
  if (!value) return ''
  return value.startsWith('clinic:') ? value : `clinic:${value}`
}

/**
 * Clínica objetivo del acto Drive.
 * Superadmin puede pasar clinicId/tenant_id de cualquier sede; el resto solo la propia.
 */
export function resolveManagedClinicId(user, requestedClinicId) {
  const own = canonicalClinicIdOf(user)
  const requested = asCanonicalClinicId(requestedClinicId)

  if (isGoogleDriveSuperAdmin(user)) {
    return requested || own
  }

  if (requested && own && !clinicKeyInScope(requested, own, clinicSyncAliasIds(user).aliases)) {
    const err = new Error('No puede gestionar Google Drive de otra clínica.')
    err.code = 'FORBIDDEN_DRIVE_TENANT'
    err.status = 403
    throw err
  }

  return own
}

/**
 * Recolecta todas las variantes posibles de clinicId desde la request + sesión.
 * Orden: body → query → header → clinicSyncId → clinicId → prefijos → email.
 */
export function collectClinicIdCandidatesFromRequest(req, user) {
  const query = req?.query && typeof req.query === 'object' ? req.query : {}
  const body = req?.body && typeof req.body === 'object' ? req.body : {}
  const headers = req?.headers && typeof req.headers === 'object' ? req.headers : {}
  const headerClinic = String(
    headers['x-clinic-id'] || headers['X-Clinic-Id'] || '',
  ).trim()

  const raw = [
    body.clinicId,
    body.tenant_id,
    body.clinica_id,
    query.clinicId,
    query.tenant_id,
    query.clinica_id,
    headerClinic,
    user?.clinicSyncId,
    user?.clinicId,
    user?.id,
    user?.email,
  ]

  const out = []
  const seen = new Set()
  const push = (value) => {
    const v = String(value || '').trim()
    if (!v) return
    const lowerEmail =
      v.includes('@') && !v.startsWith('clinic:') ? v.toLowerCase() : v
    for (const key of [lowerEmail, v]) {
      if (!key || seen.has(key)) continue
      seen.add(key)
      out.push(key)
      if (key.startsWith('clinic:')) {
        const bare = key.slice('clinic:'.length)
        if (bare && !seen.has(bare)) {
          seen.add(bare)
          out.push(bare)
        }
      } else {
        const prefixed = `clinic:${key}`
        if (!seen.has(prefixed)) {
          seen.add(prefixed)
          out.push(prefixed)
        }
      }
    }
  }

  for (const item of raw) push(item)

  try {
    const { canonical, aliases } = clinicSyncAliasIds(user)
    push(canonical)
    for (const alias of aliases || []) push(alias)
  } catch {
    // ignore
  }

  const email = normalizeEmail(user?.email)
  if (email) {
    push(email)
    push(`clinic:${email}`)
  }

  return out
}

/**
 * Resolución unificada de credenciales Drive para status/upload/file/disconnect.
 * Prueba todas las variantes de clinicId hasta hallar una fila conectada.
 *
 * @returns {Promise<{
 *   clinicId: string | null,
 *   storageKey: string | null,
 *   connected: boolean,
 *   record: object | null,
 *   candidates: string[],
 * }>}
 */
export async function findClinicDriveCredentials(req, user) {
  const candidates = collectClinicIdCandidatesFromRequest(req, user)
  // Incluir explícitamente clinic:${user.id} y clinic:${email} (orden del contrato).
  const userId = String(user?.id || '').trim()
  const email = normalizeEmail(user?.email)
  if (userId) {
    candidates.unshift(`clinic:${userId}`, userId)
  }
  if (email) {
    candidates.unshift(`clinic:${email}`, email)
  }

  let found = await findClinicGoogleDriveRecordAmong(candidates)
  const connectedExact =
    found?.record &&
    String(found.record.status || '') === 'connected' &&
    Boolean(found.record.refreshTokenEnc && found.record.rootFolderId)

  if (!connectedExact) {
    const allowFallback = isGoogleDriveSuperAdmin(user)
    const sole = await findSoleConnectedGoogleDriveRecord({ allowFallback: true })
    // Superadmin o única fila conectada en RDS/JSON → nunca "no conectado" por mismatch de clave.
    if (sole?.record && (allowFallback || !found?.record)) {
      found = sole
    }
  }

  if (found?.record) {
    const connected =
      String(found.record.status || '') === 'connected' &&
      Boolean(found.record.refreshTokenEnc && found.record.rootFolderId)
    return {
      clinicId: String(found.record.clinicId || found.storageKey || '').trim() || null,
      storageKey: found.storageKey,
      connected,
      record: found.record,
      candidates,
    }
  }

  let fallback = null
  try {
    fallback = resolveManagedClinicId(user, candidates[0] || '')
  } catch {
    fallback = canonicalClinicIdOf(user) || null
  }

  return {
    clinicId: fallback,
    storageKey: null,
    connected: false,
    record: null,
    candidates,
  }
}

function clinicDisplayName(user) {
  const name =
    String(user?.clinicName || '').trim() ||
    String(user?.legalName || '').trim() ||
    String(user?.nombre || '').trim() ||
    'Clínica'
  return name.replace(/[\\/]+/g, '-').slice(0, 120)
}

export function rootFolderNameForClinic(clinicName) {
  return `mihistoriadental - ${String(clinicName || 'Clínica').trim() || 'Clínica'}`
}

function oauthConfigured() {
  return Boolean(
    config.googleOAuth?.clientId &&
      config.googleOAuth?.clientSecret &&
      config.googleOAuth?.redirectUri,
  )
}

export function getGoogleOAuthConfigStatus() {
  return {
    configured: oauthConfigured(),
    redirectUri: config.googleOAuth?.redirectUri || null,
    scopes: SCOPES,
  }
}

function createOAuthClient() {
  if (!oauthConfigured()) {
    const err = new Error(
      'Google OAuth no está configurado. Defina GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET y GOOGLE_OAUTH_REDIRECT_URI (también se aceptan GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET y GOOGLE_REDIRECT_URI).',
    )
    err.code = 'GOOGLE_OAUTH_NOT_CONFIGURED'
    throw err
  }
  return new google.auth.OAuth2(
    config.googleOAuth.clientId,
    config.googleOAuth.clientSecret,
    config.googleOAuth.redirectUri,
  )
}

function stateSigningKey() {
  return String(
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY ||
      config.jwtSecret ||
      'dev-google-oauth-state-key',
  )
}

function signStatePayload(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = createHmac('sha256', stateSigningKey()).update(body).digest('base64url')
  return `${body}.${sig}`
}

function verifyStateToken(state) {
  const raw = String(state || '')
  const dot = raw.lastIndexOf('.')
  if (dot <= 0) {
    const err = new Error('State OAuth inválido.')
    err.code = 'INVALID_OAUTH_STATE'
    throw err
  }
  const body = raw.slice(0, dot)
  const sig = raw.slice(dot + 1)
  const expected = createHmac('sha256', stateSigningKey()).update(body).digest('base64url')
  const left = Buffer.from(sig)
  const right = Buffer.from(expected)
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    const err = new Error('State OAuth alterado o inválido.')
    err.code = 'INVALID_OAUTH_STATE'
    throw err
  }
  let payload
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    const err = new Error('State OAuth corrupto.')
    err.code = 'INVALID_OAUTH_STATE'
    throw err
  }
  if (!payload?.exp || Date.now() > Number(payload.exp)) {
    const err = new Error('State OAuth expirado. Vuelva a conectar Google Drive.')
    err.code = 'OAUTH_STATE_EXPIRED'
    throw err
  }
  return payload
}

/**
 * Genera la URL de consentimiento de Google (offline + consent + drive.file).
 * @param {object} user
 * @param {{ clinicId?: string }} [options]
 */
/** Solo rutas internas. Rechaza URLs absolutas y protocol-relative. */
export function sanitizeOAuthReturnPath(raw) {
  const value = String(raw || '').trim()
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/perfil'
  let parsed
  try {
    parsed = new URL(value, 'https://mihistoriadental.com')
  } catch {
    return '/perfil'
  }
  if (parsed.origin !== 'https://mihistoriadental.com') return '/perfil'
  if (parsed.pathname.includes('..')) return '/perfil'
  return `${parsed.pathname}${parsed.search}`
}

export function buildGoogleDriveConnectUrl(user, options = {}) {
  if (!canManageClinicGoogleDrive(user)) {
    const err = new Error(
      'Solo el dueño, un administrador o el superadministrador pueden conectar Google Drive.',
    )
    err.code = 'FORBIDDEN_DRIVE_CONNECT'
    err.status = 403
    throw err
  }
  const clinicId = resolveManagedClinicId(user, options.clinicId)
  if (!clinicId) {
    const err = new Error('La sesión no tiene clínica canónica asociada.')
    err.code = 'MISSING_CLINIC'
    err.status = 400
    throw err
  }

  const client = createOAuthClient()
  const state = signStatePayload({
    clinicId,
    userId: String(user.id),
    clinicName: clinicDisplayName(user),
    returnPath: sanitizeOAuthReturnPath(options.returnPath),
    exp: Date.now() + STATE_TTL_MS,
  })

  // access_type=offline + prompt=consent → Google siempre entrega refresh_token nuevo.
  const url = client.generateAuthUrl({
    ...GOOGLE_DRIVE_AUTH_URL_OPTIONS,
    scope: SCOPES,
    state,
  })

  return { url, clinicId, state }
}

async function findExistingRootFolder(drive, folderName) {
  const escaped = String(folderName).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  const q = [
    `name = '${escaped}'`,
    `mimeType = '${FOLDER_MIME}'`,
    `'root' in parents`,
    'trashed = false',
  ].join(' and ')
  const res = await drive.files.list({
    q,
    spaces: 'drive',
    fields: 'files(id, name)',
    pageSize: 5,
  })
  const files = Array.isArray(res.data?.files) ? res.data.files : []
  return files[0]?.id || null
}

async function ensureRootFolder(authClient, clinicName) {
  const drive = google.drive({ version: 'v3', auth: authClient })
  const name = rootFolderNameForClinic(clinicName)
  const existingId = await findExistingRootFolder(drive, name)
  if (existingId) return { id: existingId, name, created: false }

  const created = await drive.files.create({
    requestBody: {
      name,
      mimeType: FOLDER_MIME,
      parents: ['root'],
    },
    fields: 'id, name',
  })
  const id = created.data?.id
  if (!id) {
    const err = new Error('Google Drive no devolvió el ID de la carpeta raíz.')
    err.code = 'DRIVE_FOLDER_CREATE_FAILED'
    throw err
  }
  return { id, name, created: true }
}

async function fetchGoogleAccountEmail(authClient) {
  const oauth2 = google.oauth2({ version: 'v2', auth: authClient })
  const me = await oauth2.userinfo.get()
  const email = String(me.data?.email || '')
    .trim()
    .toLowerCase()
  if (!email) {
    const err = new Error('No se pudo leer el Gmail de la cuenta de Google.')
    err.code = 'GOOGLE_EMAIL_MISSING'
    throw err
  }
  return email
}

/**
 * Callback: code → tokens → carpeta → persistencia cifrada.
 */
export async function completeGoogleDriveOAuthCallback({ code, state }) {
  const payload = verifyStateToken(state)
  const clinicId = String(payload.clinicId || '').trim()
  const clinicName = String(payload.clinicName || 'Clínica').trim() || 'Clínica'
  const userId = String(payload.userId || '').trim()
  if (!clinicId || !code) {
    const err = new Error('Callback OAuth incompleto.')
    err.code = 'OAUTH_CALLBACK_INVALID'
    err.status = 400
    throw err
  }

  await ensureClinicGoogleDriveSchema().catch(() => undefined)

  const client = createOAuthClient()
  const { tokens } = await client.getToken(String(code))
  if (!tokens?.refresh_token && !tokens?.access_token) {
    const err = new Error('Google no devolvió tokens. Revoke el acceso de la app y vuelva a conectar con prompt=consent.')
    err.code = 'GOOGLE_TOKENS_MISSING'
    err.status = 400
    throw err
  }

  client.setCredentials(tokens)

  let refreshToken = tokens.refresh_token || null
  if (!refreshToken) {
    const existing = await getClinicGoogleDriveRecord(clinicId)
    if (existing?.refreshTokenEnc) {
      try {
        refreshToken = decryptSecret(existing.refreshTokenEnc)
      } catch {
        refreshToken = null
      }
    }
  }
  if (!refreshToken) {
    const err = new Error(
      'Google no envió refresh_token. En https://myaccount.google.com/permissions quite el acceso a mihistoriadental y vuelva a conectar.',
    )
    err.code = 'GOOGLE_REFRESH_TOKEN_MISSING'
    err.status = 400
    throw err
  }

  const googleDriveEmail = await fetchGoogleAccountEmail(client)
  const folder = await ensureRootFolder(client, clinicName)
  const connectedAt = new Date().toISOString()
  const tokenExpiresAt = tokens.expiry_date
    ? new Date(Number(tokens.expiry_date)).toISOString()
    : null

  const status = await saveClinicGoogleDriveConnection(clinicId, {
    status: 'connected',
    googleDriveEmail,
    refreshTokenEnc: encryptSecret(refreshToken),
    accessTokenEnc: tokens.access_token ? encryptSecret(tokens.access_token) : null,
    tokenExpiresAt,
    rootFolderId: folder.id,
    clinicName,
    connectedAt,
    connectedByUserId: userId,
    rootFolderName: folder.name,
  })

  return {
    ...status,
    clinicId,
    folderCreated: folder.created,
  }
}

export async function readGoogleDriveStatusForUser(user, options = {}) {
  const canManage = canManageClinicGoogleDrive(user)
  const oauth = getGoogleOAuthConfigStatus()
  const reqLike = options.req || {
    query: { clinicId: options.clinicId || '' },
    body: {},
    headers: options.headers || {},
  }
  const resolved = await findClinicDriveCredentials(reqLike, user)
  const clinicId = resolved.clinicId || resolveManagedClinicId(user, options.clinicId)
  if (!clinicId) {
    return {
      success: true,
      clinicId: null,
      canManage,
      isSuperAdmin: isGoogleDriveSuperAdmin(user),
      oauthConfigured: oauth.configured,
      connected: false,
      status: 'disconnected',
      googleDriveEmail: null,
      rootFolderId: null,
    }
  }
  const row = resolved.record
    ? {
        connected: resolved.connected,
        status: resolved.record.status || (resolved.connected ? 'connected' : 'disconnected'),
        googleDriveEmail: resolved.record.googleDriveEmail || null,
        rootFolderId: resolved.record.rootFolderId || null,
        clinicName: resolved.record.clinicName || null,
        connectedAt: resolved.record.connectedAt || null,
      }
    : await getClinicGoogleDriveStatus(clinicId)
  return {
    success: true,
    clinicId: resolved.storageKey || clinicId,
    canManage,
    isSuperAdmin: isGoogleDriveSuperAdmin(user),
    oauthConfigured: oauth.configured,
    ...row,
  }
}

export async function disconnectGoogleDriveForUser(user, options = {}) {
  if (!canManageClinicGoogleDrive(user)) {
    const err = new Error(
      'Solo el dueño, un administrador o el superadministrador pueden desconectar Google Drive.',
    )
    err.code = 'FORBIDDEN_DRIVE_DISCONNECT'
    err.status = 403
    throw err
  }
  const reqLike = options.req || {
    query: { clinicId: options.clinicId || '' },
    body: {},
    headers: options.headers || {},
  }
  const resolved = await findClinicDriveCredentials(reqLike, user)
  const clinicId =
    resolved.storageKey ||
    resolved.clinicId ||
    resolveManagedClinicId(user, options.clinicId)
  const status = await clearClinicGoogleDriveConnection(clinicId)
  return { ...status, clinicId }
}

/**
 * Cliente autenticado para la clínica (usa refresh_token cifrado de PostgreSQL).
 * Escucha 'tokens' para persistir access_token / refresh_token rotados por Google.
 * Acepta una clave o lista de candidatos; prueba variantes clinic:/bare.
 */
export async function getAuthorizedDriveClient(canonicalClinicId, candidateIds = []) {
  const candidates = [
    ...(Array.isArray(candidateIds) ? candidateIds : []),
    canonicalClinicId,
  ].filter(Boolean)
  const found = await findClinicGoogleDriveRecordAmong(candidates)
  const record = found?.record || (await getClinicGoogleDriveRecord(canonicalClinicId))
  const storageKey =
    found?.storageKey ||
    String(record?.clinicId || canonicalClinicId || '').trim()

  if (!record?.refreshTokenEnc || record.status !== 'connected') {
    const err = new Error(
      'La clínica no tiene Google Drive conectado. El dueño/admin debe vincular el Gmail antes de subir adjuntos.',
    )
    err.code = 'DRIVE_NOT_CONNECTED'
    err.status = 409
    throw err
  }

  let refreshToken
  try {
    refreshToken = decryptSecret(record.refreshTokenEnc)
  } catch (decryptError) {
    await markClinicGoogleDriveReconnectRequired(storageKey, decryptError)
  }
  if (!refreshToken) {
    await markClinicGoogleDriveReconnectRequired(storageKey, 'refresh_token vacío')
  }

  const client = createOAuthClient()
  client.setCredentials({
    refresh_token: refreshToken,
    access_token: record.accessTokenEnc ? decryptSecret(record.accessTokenEnc) : undefined,
    expiry_date: record.tokenExpiresAt ? Date.parse(record.tokenExpiresAt) : undefined,
  })

  // Google puede emitir access_token (y a veces refresh_token) al refrescar.
  client.on('tokens', async (tokens) => {
    if (!tokens || typeof tokens !== 'object') return
    try {
      const latest = (await getClinicGoogleDriveRecord(storageKey)) || record
      const patch = {}
      if (tokens.access_token) patch.accessTokenEnc = encryptSecret(tokens.access_token)
      if (tokens.expiry_date) {
        patch.tokenExpiresAt = new Date(Number(tokens.expiry_date)).toISOString()
      }
      if (tokens.refresh_token) patch.refreshTokenEnc = encryptSecret(tokens.refresh_token)
      if (Object.keys(patch).length) {
        await saveClinicGoogleDriveConnection(storageKey, {
          ...latest,
          ...patch,
          status: 'connected',
        })
      }
    } catch (error) {
      console.warn(
        '[google-drive] No se pudo persistir tokens rotados:',
        error instanceof Error ? error.message : error,
      )
    }
  })

  return {
    auth: client,
    drive: google.drive({ version: 'v3', auth: client }),
    rootFolderId: record.rootFolderId,
    googleDriveEmail: record.googleDriveEmail,
    clinicId: storageKey,
  }
}

/**
 * Si el error es invalid_grant/401, desconecta Drive y lanza RECONNECT_REQUIRED.
 * Si no es fallo de auth, re-lanza el error original.
 */
export async function rethrowAsGoogleDriveReconnectIfAuthFailure(clinicId, error) {
  if (isGoogleDriveReconnectRequiredError(error)) throw error
  if (!isGoogleDriveAuthFailure(error)) throw error
  await markClinicGoogleDriveReconnectRequired(clinicId, error)
}

/**
 * Tras OAuth siempre vuelve al origen canónico con www en producción.
 * No usa req.headers.host (puede llegar sin www) ni cae en apex
 * aunque APP_PUBLIC_URL esté mal configurada.
 */
export function oauthReturnPathFromState(state) {
  try {
    return sanitizeOAuthReturnPath(verifyStateToken(state)?.returnPath)
  } catch {
    return '/perfil'
  }
}

export function frontendRedirectAfterOAuth({ ok, errorCode, returnPath }) {
  const production = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true'
  let base = resolveAppPublicUrl(config.appPublicUrl) || ''
  try {
    const host = new URL(base || CANONICAL_PRODUCTION_ORIGIN).hostname.toLowerCase()
    if (
      production ||
      host === 'mihistoriadental.com' ||
      host === 'www.mihistoriadental.com'
    ) {
      // En prod (o cualquier host del producto) el return OAuth es siempre www.
      if (production || host.endsWith('mihistoriadental.com')) {
        base = CANONICAL_PRODUCTION_ORIGIN
      }
    }
  } catch {
    base = production ? CANONICAL_PRODUCTION_ORIGIN : 'http://localhost:5173'
  }
  if (!base) base = production ? CANONICAL_PRODUCTION_ORIGIN : 'http://localhost:5173'

  const url = new URL(sanitizeOAuthReturnPath(returnPath), `${base.replace(/\/$/, '')}/`)
  if (ok) {
    url.searchParams.set('googleDrive', 'connected')
  } else {
    url.searchParams.set('googleDrive', 'error')
    if (errorCode) url.searchParams.set('code', String(errorCode))
  }
  return url.toString()
}
