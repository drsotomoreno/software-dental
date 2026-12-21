/**
 * Resuelve el UUID de clínica para la configuración del emisor electrónico DIAN.
 * La cuenta maestra firma clinica_id NULL; el tenant activo sale de la sesión,
 * del cubo canónico o de un selector explícito.
 */
import { createHash } from 'node:crypto'
import { withPgClientInteractive } from './durableStore.js'
import { isSuperAdminUser, listAllSubscriptionUsers } from './subscriptionAuthStore.js'
import { ensureAlanubeSchema } from './alanubeService.js'

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const MASTER_EMAIL = 'doctormauriciosoto@gmail.com'

export function isClinicUuid(value) {
  return UUID_RE.test(String(value || '').trim())
}

export function clinicaUuidFromCanonical(canonical) {
  const hex = createHash('sha256').update(String(canonical || '')).digest('hex').slice(0, 32)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export function requestedClinicaId(req = {}) {
  return String(
    req.body?.clinicaId ||
      req.body?.clinica_id ||
      req.query?.clinicaId ||
      req.query?.clinica_id ||
      req.headers?.['x-clinic-id'] ||
      req.headers?.['x-clinica-id'] ||
      '',
  ).trim()
}

export function sessionClinicCandidate(user = {}) {
  if (!user || user.is_superadmin === true) return ''
  return String(user.clinica_id || user.clinicId || user.id || '').trim()
}

function texto(value) {
  return String(value || '').trim()
}

function canonicalKeys(raw) {
  const value = texto(raw)
  if (!value) return []
  const bare = value.startsWith('clinic:') ? value.slice('clinic:'.length) : value
  return [...new Set([value, bare, `clinic:${bare}`].filter(Boolean))]
}

async function perfilSesion(user, deps) {
  const listUsers = deps.listUsers ?? listAllSubscriptionUsers
  const id = texto(user?.id)
  if (!id) return { email: texto(user?.email), clinicId: texto(user?.clinicId || user?.clinica_id) }
  try {
    const users = await listUsers()
    const found = (users || []).find((item) => String(item.id) === id)
    return {
      email: texto(found?.email || user?.email),
      clinicId: texto(found?.clinicId || user?.clinicId || user?.clinica_id),
      nombre: texto(found?.clinicName || found?.nombre || found?.legalName),
    }
  } catch {
    return { email: texto(user?.email), clinicId: texto(user?.clinicId || user?.clinica_id) }
  }
}

async function buscarUuidExistente(client, candidatos, canonicales) {
  const ids = [...new Set(candidatos.filter(isClinicUuid))]
  if (ids.length) {
    const config = await client.query(
      `SELECT clinica_id::text AS id
         FROM clinica_alanube_config
        WHERE clinica_id::text = ANY($1::text[])
        LIMIT 1`,
      [ids],
    )
    if (config.rows[0]?.id) return String(config.rows[0].id)

    const clinica = await client.query(
      `SELECT id::text AS id
         FROM clinicas
        WHERE id::text = ANY($1::text[])
        LIMIT 1`,
      [ids],
    )
    if (clinica.rows[0]?.id) return String(clinica.rows[0].id)
  }

  const keys = [...new Set(canonicales.filter(Boolean))]
  if (keys.length) {
    const byCanonical = await client.query(
      `SELECT id::text AS id
         FROM clinicas
        WHERE clinic_canonical_id = ANY($1::text[])
        LIMIT 1`,
      [keys],
    )
    if (byCanonical.rows[0]?.id) return String(byCanonical.rows[0].id)
  }
  return ''
}

async function asegurarClinica(client, clinicaId, nombre, canonical) {
  await client.query(
    `INSERT INTO clinicas (id, nombre, clinic_canonical_id)
     VALUES ($1::uuid, $2::text, $3::text)
     ON CONFLICT (id) DO UPDATE SET
       clinic_canonical_id = COALESCE(clinicas.clinic_canonical_id, EXCLUDED.clinic_canonical_id)`,
    [clinicaId, texto(nombre).slice(0, 255) || 'Clínica', texto(canonical) || null],
  )
}

async function listarClinicas(client) {
  const { rows } = await client.query(
    `SELECT id::text AS id, COALESCE(NULLIF(btrim(nombre), ''), 'Clínica') AS nombre
       FROM clinicas
      ORDER BY nombre ASC
      LIMIT 200`,
  )
  return rows.map((row) => ({ id: String(row.id), nombre: String(row.nombre) }))
}

/**
 * @returns {Promise<{ clinicaId: string, clinicas: Array<{id:string,nombre:string}>, requiereSelector: boolean }>}
 */
export async function resolveAlanubeClinicContext(req, deps = {}) {
  const user = req?.user || {}
  const requested = requestedClinicaId(req)
  const superadmin = user.is_superadmin === true || isSuperAdminUser(user)
  const perfil = await perfilSesion(user, deps)
  const ensureSchema = deps.ensureSchema ?? ensureAlanubeSchema
  const run = deps.withPg ?? withPgClientInteractive

  await ensureSchema()

  return run(async (client) => {
    const clinicas = superadmin ? await listarClinicas(client) : []

    if (superadmin && requested) {
      let clinicaId = requested
      if (!isClinicUuid(clinicaId)) {
        const keys = canonicalKeys(clinicaId)
        clinicaId =
          (await buscarUuidExistente(client, keys.map(clinicaUuidFromCanonical), keys)) ||
          clinicaUuidFromCanonical(keys.find((key) => key.startsWith('clinic:')) || `clinic:${clinicaId}`)
      }
      if (!isClinicUuid(clinicaId)) {
        throw Object.assign(new Error('Seleccione la clínica del emisor electrónico DIAN.'), {
          code: 'CLINICA_REQUERIDA',
          status: 400,
        })
      }
      await asegurarClinica(client, clinicaId, perfil.nombre || 'Clínica', '')
      return {
        clinicaId,
        clinicas,
        requiereSelector: clinicas.length > 1,
      }
    }

    const sessionRaw = superadmin
      ? perfil.clinicId || texto(user.id)
      : sessionClinicCandidate(user) || perfil.clinicId
    const email = perfil.email || (superadmin ? MASTER_EMAIL : '')
    const canonicales = [
      ...canonicalKeys(sessionRaw),
      ...canonicalKeys(email),
      ...(superadmin ? canonicalKeys(`clinic:${MASTER_EMAIL}`) : []),
    ]
    const candidatos = [
      sessionRaw,
      texto(user.id),
      ...canonicales.map((key) => (isClinicUuid(key) ? key : clinicaUuidFromCanonical(key.startsWith('clinic:') ? key : `clinic:${key}`))),
    ]

    let clinicaId = await buscarUuidExistente(client, candidatos, canonicales)

    if (!clinicaId && superadmin) {
      const configs = await client.query(
        `SELECT clinica_id::text AS id FROM clinica_alanube_config ORDER BY updated_at DESC NULLS LAST LIMIT 2`,
      )
      if (configs.rows.length === 1) clinicaId = String(configs.rows[0].id)
      else if (clinicas.length === 1) clinicaId = clinicas[0].id
    }

    if (!clinicaId) {
      const fallbackKey = superadmin
        ? `clinic:${MASTER_EMAIL}`
        : sessionRaw
          ? sessionRaw.startsWith('clinic:')
            ? sessionRaw
            : `clinic:${sessionRaw}`
          : ''
      if (fallbackKey) {
        clinicaId = isClinicUuid(sessionRaw) ? sessionRaw : clinicaUuidFromCanonical(fallbackKey)
      }
    }

    if (!isClinicUuid(clinicaId)) {
      throw Object.assign(new Error('Seleccione la clínica del emisor electrónico DIAN.'), {
        code: 'CLINICA_REQUERIDA',
        status: 400,
      })
    }

    await asegurarClinica(
      client,
      clinicaId,
      perfil.nombre || email || 'Clínica',
      canonicales.find((key) => key.startsWith('clinic:')) || '',
    )

    return {
      clinicaId,
      clinicas,
      requiereSelector: superadmin && clinicas.length > 1,
    }
  })
}
