/**
 * Persistencia del módulo WhatsApp / Chatbot por clínica (Postgres).
 * Credenciales Meta cifradas; saldos y follow-ups de inasistencia.
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  creditsForWhatsappPackage,
  getWhatsappPackageById,
  whatsappSubscriptionSnapshot,
  WHATSAPP_PACKAGES,
} from '../../shared/whatsappPackages.js'
import { encryptSecret } from '../utils/tokenEncryption.js'
import { withPgClient } from './durableStore.js'
import { splitSqlStatements } from './consultasRepository.js'
import { syncAuthUserToTenantTables } from './tenantRbacStore.js'

const DIR = dirname(fileURLToPath(import.meta.url))
const MIGRATION_FILE = join(DIR, '../db/migrations/20261124180000_whatsapp_chatbot_module.sql')
const CONTACT_PHONE_MIGRATION = join(
  DIR,
  '../db/migrations/20261130210000_whatsapp_contact_phone.sql',
)
const TOKEN_STATUS_MIGRATION = join(
  DIR,
  '../db/migrations/20261201010000_whatsapp_token_status.sql',
)
const WHATSAPP_RESPONSE_MIGRATION = join(
  DIR,
  '../db/migrations/20261204120000_appointments_whatsapp_response.sql',
)

const NO_SHOW_STATUSES = new Set([
  'active',
  'pending_manual_call',
  'scheduled',
  'opted_out',
  'archived',
])

let schemaReady = null

/** E.164 dígitos (sin +); celular CO 10 dígitos que empieza en 3 → 57… */
export function normalizeClinicContactPhone(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.length === 10 && digits.startsWith('3')) return `57${digits}`
  if (digits.startsWith('57') && digits.length >= 12) return digits
  return digits
}

function isPlatformMetaReady() {
  const phoneNumberId = String(
    process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_WHATSAPP_PHONE_NUMBER_ID || '',
  ).trim()
  const token = String(
    process.env.WHATSAPP_ACCESS_TOKEN || process.env.META_WHATSAPP_TOKEN || '',
  ).trim()
  return Boolean(phoneNumberId && token)
}

/**
 * UUID canónico de 36 caracteres (el tipo `uuid` de PostgreSQL).
 * No exige versión RFC 1–5 ni variante 8/9/a/b: `clinicas.id` puede ser
 * hex válido con nibbles no RFC (p. ej. `9f65851e-40a3-972d-dcea-ce65116db776`),
 * y `creditWhatsappPurchase` debe aceptarlo.
 */
function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    String(value ?? '').trim(),
  )
}

async function ensureContactPhoneColumn(client) {
  // Idempotente y seguro si RDS aún no aplicó la migración suelta.
  await client.query(
    `ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS whatsapp_contact_phone VARCHAR(32)`,
  )
  try {
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_clinicas_whatsapp_contact_phone
         ON clinicas (whatsapp_contact_phone)
        WHERE whatsapp_contact_phone IS NOT NULL AND btrim(whatsapp_contact_phone) <> ''`,
    )
  } catch {
    /* índice opcional; no bloquea arranque ni guardado */
  }
}

async function ensureTokenStatusColumns(client) {
  await client.query(
    `ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS whatsapp_token_status VARCHAR(32)`,
  )
  await client.query(
    `ALTER TABLE clinicas ADD COLUMN IF NOT EXISTS whatsapp_token_error_at TIMESTAMP WITH TIME ZONE`,
  )
}

export async function ensureWhatsappClinicSchema() {
  if (!schemaReady) {
    schemaReady = withPgClient(async (client) => {
      const sql = await readFile(MIGRATION_FILE, 'utf8')
      for (const statement of splitSqlStatements(sql)) {
        await client.query(statement)
      }
      try {
        const contactSql = await readFile(CONTACT_PHONE_MIGRATION, 'utf8')
        for (const statement of splitSqlStatements(contactSql)) {
          await client.query(statement)
        }
      } catch (error) {
        console.warn(
          '[WhatsAppClinic] Migración contact_phone por archivo omitida; fallback ALTER:',
          error instanceof Error ? error.message : error,
        )
        await ensureContactPhoneColumn(client)
      }
      // Garantiza columna aunque el archivo SQL no exista en el deploy.
      await ensureContactPhoneColumn(client)
      try {
        const tokenSql = await readFile(TOKEN_STATUS_MIGRATION, 'utf8')
        for (const statement of splitSqlStatements(tokenSql)) {
          await client.query(statement)
        }
      } catch (error) {
        console.warn(
          '[WhatsAppClinic] Migración token_status por archivo omitida; fallback ALTER:',
          error instanceof Error ? error.message : error,
        )
        await ensureTokenStatusColumns(client)
      }
      await ensureTokenStatusColumns(client)
      // Columnas operativas del motor de envíos (idempotentes).
      await client.query(
        `ALTER TABLE appointments ADD COLUMN IF NOT EXISTS patient_phone VARCHAR(32)`,
      )
      await client.query(
        `ALTER TABLE appointments ADD COLUMN IF NOT EXISTS patient_name VARCHAR(255)`,
      )
      await client.query(
        `ALTER TABLE appointments ADD COLUMN IF NOT EXISTS patient_sync_id TEXT`,
      )
      try {
        const responseSql = await readFile(WHATSAPP_RESPONSE_MIGRATION, 'utf8')
        for (const statement of splitSqlStatements(responseSql)) {
          await client.query(statement)
        }
      } catch (error) {
        console.warn(
          '[WhatsAppClinic] Migración whatsapp_response por archivo omitida; fallback ALTER:',
          error instanceof Error ? error.message : error,
        )
      }
      await client.query(
        `ALTER TABLE appointments ADD COLUMN IF NOT EXISTS whatsapp_response_status VARCHAR(32)`,
      )
      await client.query(
        `ALTER TABLE appointments ADD COLUMN IF NOT EXISTS whatsapp_response_at TIMESTAMP WITH TIME ZONE`,
      )
    }).catch((error) => {
      schemaReady = null
      throw error
    })
  }
  return schemaReady
}

/**
 * Asegura fila en `clinicas` y devuelve UUID del tenant.
 * @param {object} user sesión (titular o colaborador)
 */
export async function resolveClinicUuid(user) {
  if (!user) return null
  const ownerId = String(user.clinicId || user.clinica_id || user.id || '').trim()
  if (isUuid(ownerId)) {
    await ensureWhatsappClinicSchema()
    await withPgClient(async (client) => {
      await client.query(
        `INSERT INTO clinicas (id, nombre)
         VALUES ($1::uuid, $2::text)
         ON CONFLICT (id) DO NOTHING`,
        [
          ownerId,
          String(user.clinicName || user.nombre || 'Clínica').trim() || 'Clínica',
        ],
      )
    })
    return ownerId
  }

  const synced = await syncAuthUserToTenantTables(user)
  if (synced?.clinicaId && isUuid(synced.clinicaId)) return synced.clinicaId

  if (user.email) {
    await ensureWhatsappClinicSchema()
    const row = await withPgClient(async (client) => {
      const result = await client.query(
        `SELECT clinica_id FROM usuarios WHERE lower(email) = lower($1::text) LIMIT 1`,
        [String(user.email)],
      )
      return result.rows[0] || null
    })
    if (row?.clinica_id) return String(row.clinica_id)
  }

  return null
}

function normalizeTokenStatus(raw) {
  const value = String(raw || '')
    .trim()
    .toLowerCase()
  if (value === 'expired' || value === 'ok') return value
  return null
}

function publicClinicWhatsapp(row) {
  if (!row) {
    return {
      whatsapp_connected: false,
      whatsapp_phone_number_id: null,
      whatsapp_waba_id: null,
      whatsapp_contact_phone: null,
      whatsapp_wa_me_url: null,
      uses_platform_sender: isPlatformMetaReady(),
      has_access_token: false,
      whatsapp_token_status: null,
      whatsapp_own_token_expired: false,
      whatsapp_token_error_at: null,
      reminders_balance: 0,
      chatbot_sessions_balance: 0,
      chatbot_enabled: false,
    }
  }
  // Columna/valor opcionales: nunca romper status ni guardado.
  const contactPhone =
    normalizeClinicContactPhone(
      row.whatsapp_contact_phone != null ? row.whatsapp_contact_phone : '',
    ) || null
  const tokenStatus = normalizeTokenStatus(row.whatsapp_token_status)
  const ownTokenExpired = tokenStatus === 'expired'
  const hasOwnMeta =
    !ownTokenExpired &&
    Boolean(row.whatsapp_phone_number_id) &&
    Boolean(row.whatsapp_access_token)
  const platformReady = isPlatformMetaReady()
  const connected =
    (!ownTokenExpired && row.whatsapp_connected === true) ||
    (Boolean(contactPhone) && (hasOwnMeta || platformReady))
  return {
    whatsapp_connected: connected,
    whatsapp_phone_number_id: hasOwnMeta ? row.whatsapp_phone_number_id || null : null,
    whatsapp_waba_id: hasOwnMeta ? row.whatsapp_waba_id || null : null,
    whatsapp_contact_phone: contactPhone,
    whatsapp_wa_me_url: contactPhone ? `https://wa.me/${contactPhone}` : null,
    uses_platform_sender: platformReady && !hasOwnMeta,
    has_access_token: hasOwnMeta || platformReady,
    whatsapp_token_status: ownTokenExpired
      ? 'expired'
      : hasOwnMeta
        ? tokenStatus || 'ok'
        : platformReady
          ? 'platform'
          : tokenStatus,
    whatsapp_own_token_expired: ownTokenExpired,
    whatsapp_token_error_at: row.whatsapp_token_error_at
      ? new Date(row.whatsapp_token_error_at).toISOString()
      : null,
    reminders_balance: Number(row.reminders_balance) || 0,
    chatbot_sessions_balance: Number(row.chatbot_sessions_balance) || 0,
    chatbot_enabled: row.chatbot_enabled === true,
  }
}

export async function getClinicWhatsappRow(clinicId) {
  await ensureWhatsappClinicSchema()
  return withPgClient(async (client) => {
    const result = await client.query(
      `SELECT id,
              nombre,
              direccion,
              clinic_canonical_id,
              whatsapp_phone_number_id,
              whatsapp_waba_id,
              whatsapp_access_token,
              whatsapp_connected,
              whatsapp_contact_phone,
              whatsapp_token_status,
              whatsapp_token_error_at,
              reminders_balance,
              chatbot_sessions_balance,
              chatbot_enabled
         FROM clinicas
        WHERE id::text = $1::text
        LIMIT 1`,
      [String(clinicId)],
    )
    return result.rows[0] || null
  })
}

/**
 * Desconecta el token Meta propio de la clínica tras 401/code 190.
 * Conserva whatsapp_contact_phone (wa.me) y saldos por clínica.
 * Los envíos posteriores usan la línea plataforma si está configurada.
 */
export async function markClinicOwnTokenExpired(
  clinicId,
  { httpStatus = null, code = null } = {},
) {
  const id = String(clinicId || '').trim()
  if (!id || !isUuid(id)) {
    return { ok: false, skipped: true, error: 'clinicId inválido' }
  }
  try {
    await ensureWhatsappClinicSchema()
    const row = await withPgClient(async (client) => {
      await ensureTokenStatusColumns(client)
      const result = await client.query(
        `UPDATE clinicas
            SET whatsapp_connected = FALSE,
                whatsapp_access_token = NULL,
                whatsapp_phone_number_id = NULL,
                whatsapp_waba_id = NULL,
                whatsapp_token_status = 'expired',
                whatsapp_token_error_at = CURRENT_TIMESTAMP
          WHERE id::text = $1::text
          RETURNING id, whatsapp_token_status, whatsapp_token_error_at, whatsapp_contact_phone`,
        [id],
      )
      return result.rows[0] || null
    })
    if (!row) return { ok: false, skipped: true, error: 'clínica no encontrada' }
    console.warn('[WhatsAppClinic] token propio marcado expired', {
      clinicId: id,
      httpStatus,
      code,
    })
    return {
      ok: true,
      clinicId: id,
      whatsapp_token_status: 'expired',
      whatsapp_token_error_at: row.whatsapp_token_error_at
        ? new Date(row.whatsapp_token_error_at).toISOString()
        : null,
      whatsapp_contact_phone: row.whatsapp_contact_phone || null,
    }
  } catch (error) {
    console.warn(
      '[WhatsAppClinic] markClinicOwnTokenExpired failed',
      error instanceof Error ? error.message : error,
    )
    return {
      ok: false,
      skipped: false,
      error: error instanceof Error ? error.message : 'mark expired failed',
    }
  }
}

export async function countPendingManualCalls(clinicId) {
  await ensureWhatsappClinicSchema()
  return withPgClient(async (client) => {
    const result = await client.query(
      `SELECT COUNT(*)::int AS total
         FROM no_show_followups
        WHERE clinic_id::text = $1::text
          AND status = 'pending_manual_call'`,
      [String(clinicId)],
    )
    return Number(result.rows[0]?.total) || 0
  })
}

export async function getWhatsappStatusForUser(user) {
  const clinicId = await resolveClinicUuid(user)
  if (!clinicId) {
    return {
      ok: false,
      status: 404,
      error: 'No se encontró la clínica asociada a la sesión.',
    }
  }

  const [row, pendingManualCall] = await Promise.all([
    getClinicWhatsappRow(clinicId),
    countPendingManualCalls(clinicId),
  ])

  return {
    ok: true,
    clinic_id: clinicId,
    ...publicClinicWhatsapp(row),
    pending_manual_call: pendingManualCall,
    subscription: whatsappSubscriptionSnapshot(user),
    packages: WHATSAPP_PACKAGES,
  }
}

/**
 * Acredita un paquete tras pago Bold APPROVED (idempotente por payment_reference).
 */
export async function creditWhatsappPurchase({
  clinicId,
  packageId,
  paymentReference,
  amountCop,
} = {}) {
  const pack = getWhatsappPackageById(packageId)
  if (!pack) {
    return { ok: false, status: 400, error: 'Paquete WhatsApp inválido.' }
  }
  if (!clinicId || !isUuid(clinicId)) {
    return { ok: false, status: 400, error: 'clinic_id inválido.' }
  }

  const credits = creditsForWhatsappPackage(pack)
  const reference =
    String(paymentReference || '').trim() || `WA-${pack.id}-${Date.now()}-${randomUUID().slice(0, 8)}`
  const amount = Math.round(Number(amountCop ?? pack.amountCOP) || pack.amountCOP)

  await ensureWhatsappClinicSchema()

  return withPgClient(async (client) => {
    await client.query('BEGIN')
    try {
      const existing = await client.query(
        `SELECT id, credits_added, type
           FROM whatsapp_purchases
          WHERE payment_reference = $1::text
          LIMIT 1`,
        [reference],
      )
      if (existing.rows[0]) {
        const balances = await client.query(
          `SELECT reminders_balance, chatbot_sessions_balance
             FROM clinicas WHERE id::text = $1::text LIMIT 1`,
          [String(clinicId)],
        )
        await client.query('ROLLBACK')
        return {
          ok: true,
          duplicate: true,
          purchase_id: existing.rows[0].id,
          credits_added: Number(existing.rows[0].credits_added) || credits,
          type: existing.rows[0].type,
          reminders_balance: Number(balances.rows[0]?.reminders_balance) || 0,
          chatbot_sessions_balance: Number(balances.rows[0]?.chatbot_sessions_balance) || 0,
        }
      }

      const balanceCol =
        pack.type === 'chatbot' ? 'chatbot_sessions_balance' : 'reminders_balance'

      const updated = await client.query(
        `UPDATE clinicas
            SET ${balanceCol} = COALESCE(${balanceCol}, 0) + $2::int
          WHERE id::text = $1::text
          RETURNING reminders_balance, chatbot_sessions_balance`,
        [String(clinicId), credits],
      )
      if (!updated.rows[0]) {
        await client.query('ROLLBACK')
        return { ok: false, status: 404, error: 'Clínica no encontrada para acreditar créditos.' }
      }

      const inserted = await client.query(
        `INSERT INTO whatsapp_purchases (
           id, clinic_id, package_id, package_name, type,
           credits_added, amount_cop, payment_reference
         ) VALUES (
           $1::uuid, $2::uuid, $3::text, $4::text, $5::text,
           $6::int, $7::int, $8::text
         )
         RETURNING id, created_at`,
        [
          randomUUID(),
          clinicId,
          pack.id,
          pack.name,
          pack.type,
          credits,
          amount,
          reference,
        ],
      )

      await client.query('COMMIT')
      return {
        ok: true,
        duplicate: false,
        purchase_id: inserted.rows[0].id,
        package_id: pack.id,
        type: pack.type,
        credits_added: credits,
        payment_reference: reference,
        reminders_balance: Number(updated.rows[0].reminders_balance) || 0,
        chatbot_sessions_balance: Number(updated.rows[0].chatbot_sessions_balance) || 0,
        created_at: inserted.rows[0].created_at,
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

/**
 * Actualiza WhatsApp de la clínica.
 * Flujo simple: solo `contactPhone` (E.164) — el envío usa Meta Cloud API
 * plataforma tras bambalinas. Opcionalmente acepta credenciales Meta propias.
 * subscribed_apps es best-effort y no bloquea el guardado.
 */
export async function updateClinicWhatsappCredentials(
  clinicId,
  {
    phoneNumberId,
    wabaId,
    accessToken,
    connected,
    chatbotEnabled,
    contactPhone,
  } = {},
) {
  await ensureWhatsappClinicSchema()
  const plainToken =
    accessToken != null && String(accessToken).trim() ? String(accessToken).trim() : ''
  const tokenEnc = plainToken ? encryptSecret(plainToken) : undefined
  const nextPhone =
    phoneNumberId != null ? String(phoneNumberId).trim() || null : null
  const nextWaba = wabaId != null ? String(wabaId).trim() || null : null
  const nextContact =
    contactPhone !== undefined
      ? normalizeClinicContactPhone(contactPhone) || null
      : undefined

  let connectedFlag = typeof connected === 'boolean' ? connected : null
  if (connectedFlag == null && nextPhone && nextWaba && plainToken) {
    connectedFlag = true
  }
  if (
    connectedFlag == null &&
    nextContact &&
    (isPlatformMetaReady() || (nextPhone && plainToken) || Boolean(tokenEnc))
  ) {
    connectedFlag = true
  }

  const row = await withPgClient(async (client) => {
    // Por si ensure corrió antes de que existiera la migración en el artefacto.
    await ensureContactPhoneColumn(client)
    const resetTokenStatus = Boolean(plainToken || nextPhone)
    const result = await client.query(
      `UPDATE clinicas SET
         whatsapp_phone_number_id = COALESCE($2::text, whatsapp_phone_number_id),
         whatsapp_waba_id = COALESCE($3::text, whatsapp_waba_id),
         whatsapp_access_token = COALESCE($4::text, whatsapp_access_token),
         whatsapp_connected = COALESCE($5::boolean, whatsapp_connected),
         chatbot_enabled = COALESCE($6::boolean, chatbot_enabled),
         whatsapp_contact_phone = COALESCE($7::text, whatsapp_contact_phone),
         whatsapp_token_status = CASE
           WHEN $8::boolean THEN 'ok'
           ELSE whatsapp_token_status
         END,
         whatsapp_token_error_at = CASE
           WHEN $8::boolean THEN NULL
           ELSE whatsapp_token_error_at
         END
       WHERE id::text = $1::text
       RETURNING id, nombre, direccion, clinic_canonical_id,
                 whatsapp_phone_number_id, whatsapp_waba_id, whatsapp_access_token,
                 whatsapp_connected, whatsapp_contact_phone,
                 whatsapp_token_status, whatsapp_token_error_at,
                 reminders_balance, chatbot_sessions_balance, chatbot_enabled`,
      [
        String(clinicId),
        nextPhone,
        nextWaba,
        tokenEnc ?? null,
        connectedFlag,
        typeof chatbotEnabled === 'boolean' ? chatbotEnabled : null,
        nextContact === undefined ? null : nextContact,
        resetTokenStatus,
      ],
    )
    return result.rows[0] || null
  })

  const publicRow = publicClinicWhatsapp(row)
  const shouldSubscribe =
    Boolean(row?.whatsapp_waba_id) &&
    Boolean(row?.whatsapp_access_token) &&
    (Boolean(plainToken) || nextWaba != null || connectedFlag === true || nextPhone != null)

  let waba_subscription = null
  if (shouldSubscribe) {
    waba_subscription = await subscribeWabaAppBestEffort({
      wabaId: row.whatsapp_waba_id,
      accessTokenPlain: plainToken || null,
      accessTokenEnc: row.whatsapp_access_token,
    })
  }

  return { ...publicRow, waba_subscription }
}

/**
 * Guarda solo el celular de la clínica (registro / settings).
 * No lanza si falla Graph; no bloquea el alta de usuarios.
 */
export async function bindClinicWhatsappContactPhone(
  clinicId,
  contactPhone,
  { clinicName } = {},
) {
  const clinic = String(clinicId || '').trim()
  const phone = normalizeClinicContactPhone(contactPhone)
  if (!clinic || !isUuid(clinic) || !phone) {
    return { ok: false, skipped: true, error: 'clinicId o teléfono inválido.' }
  }
  try {
    await ensureWhatsappClinicSchema()
    await withPgClient(async (client) => {
      await client.query(
        `INSERT INTO clinicas (id, nombre)
         VALUES ($1::uuid, $2::text)
         ON CONFLICT (id) DO NOTHING`,
        [clinic, String(clinicName || 'Clínica').trim() || 'Clínica'],
      )
    })
    const updated = await updateClinicWhatsappCredentials(clinic, {
      contactPhone: phone,
      connected: true,
    })
    return { ok: true, ...updated }
  } catch (error) {
    console.warn(
      '[WhatsAppClinic]',
      'bind contact phone failed',
      error instanceof Error ? error.message : error,
    )
    return {
      ok: false,
      skipped: false,
      error: error instanceof Error ? error.message : 'bind failed',
    }
  }
}

/**
 * POST /{waba-id}/subscribed_apps — best effort, sin lanzar ni filtrar el token.
 */
async function subscribeWabaAppBestEffort({ wabaId, accessTokenPlain, accessTokenEnc }) {
  try {
    const { subscribeWabaApp } = await import('./metaWhatsappClient.js')
    let token = accessTokenPlain ? String(accessTokenPlain).trim() : ''
    if (!token && accessTokenEnc) {
      const { decryptSecret } = await import('../utils/tokenEncryption.js')
      token = decryptSecret(String(accessTokenEnc))
    }
    return await subscribeWabaApp({ wabaId, accessToken: token })
  } catch (error) {
    console.warn(
      '[WhatsAppClinic]',
      'subscribed_apps best-effort failed',
      error instanceof Error ? error.message : error,
    )
    return {
      ok: false,
      skipped: false,
      error: error instanceof Error ? error.message : 'subscribed_apps failed',
    }
  }
}

export async function listNoShowFollowups(clinicId, { status } = {}) {
  await ensureWhatsappClinicSchema()
  return withPgClient(async (client) => {
    const params = [String(clinicId)]
    let filter = ''
    if (status && NO_SHOW_STATUSES.has(String(status))) {
      params.push(String(status))
      filter = ` AND status = $${params.length}::text`
    } else {
      filter = ` AND status IN ('active', 'pending_manual_call', 'scheduled')`
    }

    const result = await client.query(
      `SELECT f.id, f.clinic_id, f.patient_id, f.missed_appointment_id, f.step,
              f.next_send_at, f.last_attempt_at, f.status, f.receptionist_notes,
              f.created_at, f.updated_at,
              a.patient_name,
              a.patient_phone,
              a.start_time AS missed_start_time,
              a.sync_id AS appointment_sync_id,
              a.patient_sync_id
         FROM no_show_followups f
         LEFT JOIN appointments a ON a.id = f.missed_appointment_id
        WHERE f.clinic_id::text = $1::text
          ${filter.replace(/\bstatus\b/g, 'f.status')}
        ORDER BY
          CASE f.status
            WHEN 'pending_manual_call' THEN 0
            WHEN 'active' THEN 1
            WHEN 'scheduled' THEN 2
            ELSE 3
          END,
          f.next_send_at ASC NULLS LAST
        LIMIT 200`,
      params,
    )
    return result.rows
  })
}

export async function patchNoShowFollowup(clinicId, followupId, patch = {}) {
  await ensureWhatsappClinicSchema()
  if (!isUuid(followupId)) {
    return { ok: false, status: 400, error: 'id de follow-up inválido.' }
  }

  const notes =
    patch.receptionist_notes !== undefined
      ? patch.receptionist_notes == null
        ? null
        : String(patch.receptionist_notes)
      : undefined
  const status =
    patch.status !== undefined
      ? String(patch.status || '')
          .trim()
          .toLowerCase()
      : undefined

  if (status !== undefined && !NO_SHOW_STATUSES.has(status)) {
    return {
      ok: false,
      status: 400,
      error:
        'status inválido. Use: active, pending_manual_call, scheduled, opted_out, archived.',
    }
  }

  return withPgClient(async (client) => {
    const existing = await client.query(
      `SELECT id, status, receptionist_notes
         FROM no_show_followups
        WHERE id::text = $1::text
          AND clinic_id::text = $2::text
        LIMIT 1`,
      [String(followupId), String(clinicId)],
    )
    if (!existing.rows[0]) {
      return { ok: false, status: 404, error: 'Follow-up de inasistencia no encontrado.' }
    }

    const nextStatus = status ?? existing.rows[0].status
    const nextNotes = notes !== undefined ? notes : existing.rows[0].receptionist_notes

    const updated = await client.query(
      `UPDATE no_show_followups
          SET status = $3::text,
              receptionist_notes = $4::text,
              updated_at = CURRENT_TIMESTAMP
        WHERE id::text = $1::text
          AND clinic_id::text = $2::text
        RETURNING id, clinic_id, patient_id, missed_appointment_id, step,
                  next_send_at, last_attempt_at, status, receptionist_notes,
                  created_at, updated_at`,
      [String(followupId), String(clinicId), nextStatus, nextNotes],
    )

    return { ok: true, followup: updated.rows[0] }
  })
}

const CLINIC_WHATSAPP_SELECT = `
  id,
  nombre,
  clinic_canonical_id,
  whatsapp_phone_number_id,
  whatsapp_waba_id,
  whatsapp_access_token,
  whatsapp_connected,
  whatsapp_contact_phone,
  whatsapp_token_status,
  whatsapp_token_error_at,
  reminders_balance,
  chatbot_sessions_balance,
  chatbot_enabled,
  direccion
`

/** Localiza la sede por Phone Number ID de Meta (webhook, línea propia). */
export async function findClinicByWhatsappPhoneNumberId(phoneNumberId) {
  const id = String(phoneNumberId || '').trim()
  if (!id) return null
  await ensureWhatsappClinicSchema()
  return withPgClient(async (client) => {
    const result = await client.query(
      `SELECT ${CLINIC_WHATSAPP_SELECT}
         FROM clinicas
        WHERE whatsapp_phone_number_id = $1::text
        LIMIT 1`,
      [id],
    )
    return result.rows[0] || null
  })
}

/**
 * Aísla el tenant cuando varias clínicas comparten la línea plataforma:
 * sesión chatbot activa → cita reciente del paciente.
 */
export async function findClinicByPatientWhatsappPhone(patientPhone) {
  const phone = normalizeClinicContactPhone(patientPhone)
  if (!phone) return null
  const local =
    phone.length === 12 && phone.startsWith('57') ? phone.slice(2) : phone
  await ensureWhatsappClinicSchema()
  return withPgClient(async (client) => {
    const session = await client.query(
      `SELECT c.id,
              c.nombre,
              c.clinic_canonical_id,
              c.whatsapp_phone_number_id,
              c.whatsapp_waba_id,
              c.whatsapp_access_token,
              c.whatsapp_connected,
              c.whatsapp_contact_phone,
              c.whatsapp_token_status,
              c.whatsapp_token_error_at,
              c.reminders_balance,
              c.chatbot_sessions_balance,
              c.chatbot_enabled,
              c.direccion
         FROM whatsapp_chat_sessions s
         JOIN clinicas c ON c.id = s.clinic_id
        WHERE s.patient_phone = $1::text
           OR s.patient_phone = $2::text
        ORDER BY s.last_interaction_at DESC NULLS LAST
        LIMIT 1`,
      [phone, local],
    )
    if (session.rows[0]) return session.rows[0]

    const appointment = await client.query(
      `SELECT c.id,
              c.nombre,
              c.clinic_canonical_id,
              c.whatsapp_phone_number_id,
              c.whatsapp_waba_id,
              c.whatsapp_access_token,
              c.whatsapp_connected,
              c.whatsapp_contact_phone,
              c.whatsapp_token_status,
              c.whatsapp_token_error_at,
              c.reminders_balance,
              c.chatbot_sessions_balance,
              c.chatbot_enabled,
              c.direccion
         FROM appointments a
         JOIN clinicas c ON c.id = a.clinic_id
        WHERE a.patient_phone = $1::text
           OR a.patient_phone = $2::text
        ORDER BY a.start_time DESC NULLS LAST
        LIMIT 1`,
      [phone, local],
    )
    return appointment.rows[0] || null
  })
}

function platformPhoneNumberId() {
  return String(
    process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_WHATSAPP_PHONE_NUMBER_ID || '',
  ).trim()
}

/**
 * Resuelve la clínica del webhook sin cruzar datos entre cuentas.
 * Línea propia → por phone_number_id.
 * Línea plataforma (compartida) → por teléfono del paciente.
 */
export async function resolveClinicForWhatsappInbound(phoneNumberId, patientPhone) {
  const metaPhoneId = String(phoneNumberId || '').trim()
  const platformId = platformPhoneNumberId()
  const sharedPlatform = Boolean(platformId && metaPhoneId && metaPhoneId === platformId)

  if (!sharedPlatform && metaPhoneId) {
    const byMeta = await findClinicByWhatsappPhoneNumberId(metaPhoneId)
    if (byMeta) return byMeta
  }

  return findClinicByPatientWhatsappPhone(patientPhone)
}

/** Descuenta 1 recordatorio de forma atómica. */
export async function debitReminderCredit(clinicId) {
  await ensureWhatsappClinicSchema()
  return withPgClient(async (client) => {
    const result = await client.query(
      `UPDATE clinicas
          SET reminders_balance = reminders_balance - 1
        WHERE id::text = $1::text
          AND reminders_balance > 0
        RETURNING reminders_balance`,
      [String(clinicId)],
    )
    if (!result.rows[0]) {
      return { ok: false, code: 'REMINDERS_BALANCE_EMPTY', reminders_balance: 0 }
    }
    return {
      ok: true,
      reminders_balance: Number(result.rows[0].reminders_balance) || 0,
    }
  })
}

/** Reembolsa 1 crédito de recordatorio (fallo de envío Meta). */
export async function refundReminderCredit(clinicId) {
  await ensureWhatsappClinicSchema()
  return withPgClient(async (client) => {
    const result = await client.query(
      `UPDATE clinicas
          SET reminders_balance = reminders_balance + 1
        WHERE id::text = $1::text
        RETURNING reminders_balance`,
      [String(clinicId)],
    )
    return {
      ok: Boolean(result.rows[0]),
      reminders_balance: Number(result.rows[0]?.reminders_balance) || 0,
    }
  })
}

/** Descuenta 1 sesión de chatbot de forma atómica. */
export async function debitChatbotSessionCredit(clinicId) {
  await ensureWhatsappClinicSchema()
  return withPgClient(async (client) => {
    const result = await client.query(
      `UPDATE clinicas
          SET chatbot_sessions_balance = chatbot_sessions_balance - 1
        WHERE id::text = $1::text
          AND chatbot_sessions_balance > 0
        RETURNING chatbot_sessions_balance`,
      [String(clinicId)],
    )
    if (!result.rows[0]) {
      return { ok: false, code: 'CHATBOT_SESSIONS_BALANCE_EMPTY', chatbot_sessions_balance: 0 }
    }
    return {
      ok: true,
      chatbot_sessions_balance: Number(result.rows[0].chatbot_sessions_balance) || 0,
    }
  })
}

/** Reembolsa 1 sesión de chatbot si Meta rechazó el envío tras debitar. */
export async function refundChatbotSessionCredit(clinicId) {
  await ensureWhatsappClinicSchema()
  return withPgClient(async (client) => {
    const result = await client.query(
      `UPDATE clinicas
          SET chatbot_sessions_balance = chatbot_sessions_balance + 1
        WHERE id::text = $1::text
        RETURNING chatbot_sessions_balance`,
      [String(clinicId)],
    )
    return {
      ok: Boolean(result.rows[0]),
      chatbot_sessions_balance: Number(result.rows[0]?.chatbot_sessions_balance) || 0,
    }
  })
}

export async function listClinicsWithReminderBalance() {
  await ensureWhatsappClinicSchema()
  return withPgClient(async (client) => {
    const result = await client.query(
      `SELECT id,
              nombre,
              clinic_canonical_id,
              whatsapp_phone_number_id,
              whatsapp_connected,
              whatsapp_contact_phone,
              reminders_balance,
              chatbot_sessions_balance,
              chatbot_enabled
         FROM clinicas
        WHERE reminders_balance > 0
        ORDER BY reminders_balance DESC
        LIMIT 500`,
    )
    return result.rows
  })
}

export { isUuid as isClinicUuid }
