import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { isClinicUuid } from './whatsappClinicStore.js'

const DIR = dirname(fileURLToPath(import.meta.url))
const migration = join(DIR, '../db/migrations/20261124180000_whatsapp_chatbot_module.sql')
const routes = join(DIR, '../routes/whatsapp.routes.js')
const boldController = join(DIR, '../controllers/bold.controller.js')
const storeSrc = join(DIR, 'whatsappClinicStore.js')
const metaClient = join(DIR, 'metaWhatsappClient.js')
const serverEntry = join(DIR, '../../server.js')

test('isClinicUuid acepta UUID Postgres no-RFC (clinicas.id operativo)', () => {
  // Nibble de versión 9 y variante d — válidos en PG, rechazados por regex RFC 1–5 antigua.
  assert.equal(isClinicUuid('9f65851e-40a3-972d-dcea-ce65116db776'), true)
  assert.equal(isClinicUuid('309774e4-f1da-4c17-b7e2-d9425f44735e'), true)
  assert.equal(isClinicUuid('550e8400-e29b-41d4-a716-446655440000'), true)
  assert.equal(isClinicUuid('not-a-uuid'), false)
  assert.equal(isClinicUuid(''), false)
})

test('creditWhatsappPurchase valida clinic_id con isUuid laxo (fuente)', async () => {
  const src = await readFile(storeSrc, 'utf8')
  assert.match(src, /creditWhatsappPurchase/)
  assert.match(src, /!clinicId \|\| !isUuid\(clinicId\)/)
  // No debe exigir solo versiones RFC [1-5] / variante [89ab].
  assert.doesNotMatch(
    src,
    /\[\s*1-5\s*\]\[0-9a-f\]\{3\}-\[\s*89ab\s*\]\[0-9a-f\]\{3\}/,
  )
})

test('updateClinicWhatsappCredentials cifra token y dispara subscribed_apps', async () => {
  const src = await readFile(storeSrc, 'utf8')
  assert.match(src, /encryptSecret/)
  assert.match(src, /subscribeWabaAppBestEffort|subscribeWabaApp/)
  assert.match(src, /whatsapp_connected = COALESCE/)
  const meta = await readFile(metaClient, 'utf8')
  assert.match(meta, /subscribed_apps/)
  assert.match(meta, /export async function subscribeWabaApp/)
})

test('migración WhatsApp agrega columnas de clínica y tablas del módulo', async () => {
  const sql = await readFile(migration, 'utf8')
  assert.match(sql, /whatsapp_phone_number_id/)
  assert.match(sql, /whatsapp_waba_id/)
  assert.match(sql, /whatsapp_access_token/)
  assert.match(sql, /whatsapp_connected/)
  assert.match(sql, /reminders_balance/)
  assert.match(sql, /chatbot_sessions_balance/)
  assert.match(sql, /chatbot_enabled/)
  assert.match(sql, /reminder_48h_sent_at/)
  assert.match(sql, /reminder_24h_sent_at/)
  assert.match(sql, /confirmed_by_patient/)
  assert.match(sql, /CREATE TABLE IF NOT EXISTS no_show_followups/)
  assert.match(sql, /pending_manual_call/)
  assert.match(sql, /CREATE TABLE IF NOT EXISTS whatsapp_purchases/)
  assert.match(sql, /CREATE TABLE IF NOT EXISTS whatsapp_chat_sessions/)
  assert.match(sql, /window_expires_at/)
})

test('migración contacto clínica + cliente Meta con fallback plataforma', async () => {
  const contactMigration = join(DIR, '../db/migrations/20261130210000_whatsapp_contact_phone.sql')
  const contactSql = await readFile(contactMigration, 'utf8')
  assert.match(contactSql, /whatsapp_contact_phone/)
  assert.match(contactSql, /ADD COLUMN IF NOT EXISTS whatsapp_contact_phone/)

  const responseMigration = join(
    DIR,
    '../db/migrations/20261204120000_appointments_whatsapp_response.sql',
  )
  const responseSql = await readFile(responseMigration, 'utf8')
  assert.match(responseSql, /whatsapp_response_status/)
  assert.match(responseSql, /whatsapp_response_at/)

  const store = await readFile(storeSrc, 'utf8')
  assert.match(store, /normalizeClinicContactPhone/)
  assert.match(store, /bindClinicWhatsappContactPhone/)
  assert.match(store, /whatsapp_response_status/)
  assert.match(store, /resolveClinicForWhatsappInbound/)
  assert.match(store, /findClinicByPatientWhatsappPhone/)
  assert.match(store, /ensureContactPhoneColumn/)
  assert.match(store, /ADD COLUMN IF NOT EXISTS whatsapp_contact_phone/)

  const meta = await readFile(metaClient, 'utf8')
  assert.match(meta, /getPlatformMetaCredentials/)
  assert.match(meta, /source: 'platform'/)
  assert.match(meta, /buildClinicWaMeUrl/)
  assert.match(meta, /appendClinicContactFooter/)
  assert.match(meta, /isValidWhatsappRecipient/)
  assert.match(meta, /WHATSAPP_PHONE_NUMBER_ID/)
  assert.match(meta, /META_GRAPH_VERSION/)

  const job = await readFile(join(DIR, '../jobs/whatsappRemindersJob.js'), 'utf8')
  assert.match(job, /isValidWhatsappRecipient/)
  assert.match(job, /INVALID_PATIENT_PHONE/)
  assert.match(job, /buildReminderTemplateComponents/)
  assert.match(job, /appendClinicFooter:\s*false/)
})

test('rutas WhatsApp exponen status, checkout y no-shows', async () => {
  const src = await readFile(routes, 'utf8')
  assert.match(src, /\/status/)
  assert.match(src, /\/checkout/)
  assert.match(src, /\/no-shows/)
  assert.match(src, /\/appointment-statuses/)
  assert.match(src, /requirePaidWhatsappSubscription/)
  assert.match(src, /verificarToken/)
})

test('webhook Bold acredita paquetes kind=whatsapp_package', async () => {
  const src = await readFile(boldController, 'utf8')
  assert.match(src, /creditWhatsappPurchase/)
  assert.match(src, /whatsapp_package/)
})

test('server.js monta /api/whatsapp', async () => {
  const src = await readFile(serverEntry, 'utf8')
  assert.match(src, /whatsappRoutes/)
  assert.match(src, /\/api\/whatsapp/)
})
