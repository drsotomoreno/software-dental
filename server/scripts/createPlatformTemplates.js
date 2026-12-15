#!/usr/bin/env node
/**
 * Crea / verifica plantillas HSM en el WABA de la línea plataforma (superadmin).
 *
 * Recordatorios (4) — alineados con whatsappRemindersJob.js:
 *   - languageCode: 'es'
 *   - body params: {{1}} = patientName, {{2}} = appointmentWhen
 *   - nombres: cita_48h, cita_24h, inasistencia_dia_siguiente, inasistencia_semanal
 *
 * Onboarding captación (1) — exclusivo superadmin/plataforma:
 *   - bienvenida_registro (es), {{1}} = nombre del doctor
 *   - NO consume reminders_balance / chatbot_sessions_balance de clínicas
 *   - No altera Evolution ni wa.me manuales
 *
 * Uso (desde raíz del repo, con .env de producción cargado):
 *   node server/scripts/createPlatformTemplates.js
 *   node server/scripts/createPlatformTemplates.js --list-only
 *   node server/scripts/createPlatformTemplates.js --dry-run
 *   node server/scripts/createPlatformTemplates.js --onboarding-only
 *
 * No toca botones manuales wa.me de la historia clínica.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config as loadDotenv } from 'dotenv'

const __dirname = dirname(fileURLToPath(import.meta.url))
const projectRoot = join(__dirname, '../..')

for (const envPath of [join(process.cwd(), '.env'), join(projectRoot, '.env')]) {
  if (existsSync(envPath)) loadDotenv({ path: envPath, override: false })
}

const GRAPH_VERSION = String(
  process.env.META_GRAPH_VERSION || process.env.META_GRAPH_API_VERSION || 'v26.0',
)
  .trim()
  .replace(/^\/+|\/+$/g, '')

/** Exactamente el languageCode hardcodeado en whatsappRemindersJob.sendAndDebit */
const LANGUAGE = 'es'
const CATEGORY = 'UTILITY'
const listOnly = process.argv.includes('--list-only') || process.argv.includes('--list')
const dryRun = process.argv.includes('--dry-run') || process.argv.includes('--dryrun')
const onboardingOnly =
  process.argv.includes('--onboarding-only') || process.argv.includes('--onboarding')

/** Nombres canónicos (whatsappRemindersLogic TEMPLATE_*) */
const TEMPLATE_CITA_48H = 'cita_48h'
const TEMPLATE_CITA_24H = 'cita_24h'
const TEMPLATE_NO_SHOW_D1 = 'inasistencia_dia_siguiente'
const TEMPLATE_NO_SHOW_WEEK = 'inasistencia_semanal'
const TEMPLATE_ONBOARDING = 'bienvenida_registro'

/** Mismo contrato que buildReminderTemplateComponents (expectedCount: 2). */
const REMINDER_BODY_EXAMPLE = [['Juan Pérez', '2 dic 2026, 4:00 p. m.']]
/** Contrato onboarding: {{1}} = nombre del doctor (whatsappOnboarding.service). */
const ONBOARDING_BODY_EXAMPLE = [['Dra. Ana Pérez']]

/**
 * Definición canónica: 2 variables body + QUICK_REPLY.
 * El webhook reconoce "Confirmar cita" / "No contactar más" por texto.
 */
export const PLATFORM_REMINDER_TEMPLATES = [
  {
    name: TEMPLATE_CITA_48H,
    language: LANGUAGE,
    category: CATEGORY,
    body: [
      'Hola {{1}}, le recordamos su cita odontológica el {{2}} (en aprox. 48 horas).',
      'Por favor confirme su asistencia o solicite reagendar.',
    ].join(' '),
    buttons: [
      { type: 'QUICK_REPLY', text: 'Confirmar cita' },
      { type: 'QUICK_REPLY', text: 'Necesito reagendar' },
    ],
    variables: [
      { placeholder: '{{1}}', mapsTo: 'patientName', example: REMINDER_BODY_EXAMPLE[0][0] },
      { placeholder: '{{2}}', mapsTo: 'appointmentWhen', example: REMINDER_BODY_EXAMPLE[0][1] },
    ],
    bodyExample: REMINDER_BODY_EXAMPLE,
  },
  {
    name: TEMPLATE_CITA_24H,
    language: LANGUAGE,
    category: CATEGORY,
    body: [
      'Hola {{1}}, le recordamos que su cita odontológica es el {{2}} (mañana).',
      '¿Confirma su asistencia?',
    ].join(' '),
    buttons: [
      { type: 'QUICK_REPLY', text: 'Confirmar cita' },
      { type: 'QUICK_REPLY', text: 'Necesito reagendar' },
    ],
    variables: [
      { placeholder: '{{1}}', mapsTo: 'patientName', example: REMINDER_BODY_EXAMPLE[0][0] },
      { placeholder: '{{2}}', mapsTo: 'appointmentWhen', example: REMINDER_BODY_EXAMPLE[0][1] },
    ],
    bodyExample: REMINDER_BODY_EXAMPLE,
  },
  {
    name: TEMPLATE_NO_SHOW_D1,
    language: LANGUAGE,
    category: CATEGORY,
    body: [
      'Hola {{1}}, registramos que no asistió a su cita del {{2}}.',
      '¿Desea agendar una nueva cita?',
    ].join(' '),
    buttons: [
      { type: 'QUICK_REPLY', text: 'Agendar nueva cita' },
      { type: 'QUICK_REPLY', text: 'No contactar más' },
    ],
    variables: [
      { placeholder: '{{1}}', mapsTo: 'patientName', example: REMINDER_BODY_EXAMPLE[0][0] },
      { placeholder: '{{2}}', mapsTo: 'appointmentWhen', example: REMINDER_BODY_EXAMPLE[0][1] },
    ],
    bodyExample: REMINDER_BODY_EXAMPLE,
  },
  {
    name: TEMPLATE_NO_SHOW_WEEK,
    language: LANGUAGE,
    category: CATEGORY,
    body: [
      'Hola {{1}}, seguimos sin registrar una nueva cita tras la inasistencia del {{2}}.',
      '¿Desea agendar o prefiere que no le contactemos más?',
    ].join(' '),
    buttons: [
      { type: 'QUICK_REPLY', text: 'Agendar nueva cita' },
      { type: 'QUICK_REPLY', text: 'No contactar más' },
    ],
    variables: [
      { placeholder: '{{1}}', mapsTo: 'patientName', example: REMINDER_BODY_EXAMPLE[0][0] },
      { placeholder: '{{2}}', mapsTo: 'appointmentWhen', example: REMINDER_BODY_EXAMPLE[0][1] },
    ],
    bodyExample: REMINDER_BODY_EXAMPLE,
  },
]

/**
 * Captación plataforma/superadmin (whatsappOnboarding.service.js).
 * Una sola variable body; sin botones (no es chatbot clínico).
 */
export const PLATFORM_ONBOARDING_TEMPLATES = [
  {
    name: TEMPLATE_ONBOARDING,
    language: LANGUAGE,
    category: CATEGORY,
    body: [
      'Hola {{1}}, bienvenido(a) a Mi Historia Dental.',
      'Su cuenta ya está lista. Ingrese en www.mihistoriadental.com para comenzar su prueba.',
    ].join(' '),
    buttons: [],
    variables: [
      { placeholder: '{{1}}', mapsTo: 'doctorName', example: ONBOARDING_BODY_EXAMPLE[0][0] },
    ],
    bodyExample: ONBOARDING_BODY_EXAMPLE,
  },
]

function getPlatformCredentials() {
  const phoneNumberId = String(
    process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_WHATSAPP_PHONE_NUMBER_ID || '',
  ).trim()
  const accessToken = String(
    process.env.WHATSAPP_ACCESS_TOKEN ||
      process.env.META_WHATSAPP_TOKEN ||
      process.env.META_WHATSAPP_ACCESS_TOKEN ||
      '',
  ).trim()
  const wabaId = String(
    process.env.WHATSAPP_WABA_ID || process.env.META_WHATSAPP_WABA_ID || process.env.WABA_ID || '',
  ).trim()
  return { phoneNumberId, accessToken, wabaId }
}

function graphUrl(path, query = {}) {
  const base = `https://graph.facebook.com/${GRAPH_VERSION}/${path.replace(/^\//, '')}`
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v != null && v !== '') qs.set(k, String(v))
  }
  const q = qs.toString()
  return q ? `${base}?${q}` : base
}

async function graphFetch(accessToken, path, { method = 'GET', query, body } = {}) {
  const url = graphUrl(path, query)
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  })
  const raw = await response.json().catch(() => ({}))
  return { ok: response.ok, status: response.status, raw }
}

async function resolveWabaId(accessToken, phoneNumberId, envWabaId) {
  if (envWabaId) return { wabaId: envWabaId, source: 'env' }
  if (!phoneNumberId) {
    throw new Error(
      'Falta WHATSAPP_PHONE_NUMBER_ID (o WABA_ID / WHATSAPP_WABA_ID) para resolver el WABA.',
    )
  }
  const result = await graphFetch(accessToken, phoneNumberId, {
    query: { fields: 'whatsapp_business_account' },
  })
  if (!result.ok) {
    const err = result.raw?.error || {}
    throw new Error(
      `No se pudo resolver WABA desde phone_number_id: HTTP ${result.status} code=${err.code ?? '?'} ${err.message || ''}`,
    )
  }
  const wabaId = String(result.raw?.whatsapp_business_account?.id || '').trim()
  if (!wabaId) {
    throw new Error(
      'Graph no devolvió whatsapp_business_account.id. Defina WHATSAPP_WABA_ID en .env.',
    )
  }
  return { wabaId, source: 'phone_number_lookup' }
}

async function listMessageTemplates(accessToken, wabaId) {
  const all = []
  let after = null
  do {
    const query = {
      fields: 'name,status,language,category,id,rejected_reason',
      limit: '100',
    }
    if (after) query.after = after
    const result = await graphFetch(accessToken, `${wabaId}/message_templates`, { query })
    if (!result.ok) {
      const err = result.raw?.error || {}
      throw new Error(
        `Listar plantillas falló: HTTP ${result.status} code=${err.code ?? '?'} ${err.message || ''}`,
      )
    }
    const data = Array.isArray(result.raw?.data) ? result.raw.data : []
    all.push(...data)
    after = result.raw?.paging?.cursors?.after || null
    if (!result.raw?.paging?.next) after = null
  } while (after)
  return all
}

function findTemplate(templates, name, language = LANGUAGE) {
  const n = String(name).toLowerCase()
  const lang = String(language).toLowerCase()
  return templates.find(
    (t) =>
      String(t.name || '').toLowerCase() === n &&
      String(t.language || '').toLowerCase() === lang,
  )
}

function buildCreatePayload(def) {
  const components = [
    {
      type: 'BODY',
      text: def.body,
      example: { body_text: def.bodyExample || REMINDER_BODY_EXAMPLE },
    },
  ]
  if (Array.isArray(def.buttons) && def.buttons.length > 0) {
    components.push({
      type: 'BUTTONS',
      buttons: def.buttons.map((b) => ({ type: b.type, text: b.text })),
    })
  }
  return {
    name: def.name,
    language: def.language,
    category: def.category,
    allow_category_change: true,
    components,
  }
}

async function deleteTemplateByName(accessToken, wabaId, name) {
  return graphFetch(accessToken, `${wabaId}/message_templates`, {
    method: 'DELETE',
    query: { name },
  })
}

async function createTemplate(accessToken, wabaId, def) {
  return graphFetch(accessToken, `${wabaId}/message_templates`, {
    method: 'POST',
    body: buildCreatePayload(def),
  })
}

function printMappingTable() {
  console.log('\n=== Contrato recordatorios job ↔ plantilla Meta ===')
  console.log(
    ['name'.padEnd(28), 'lang'.padEnd(6), '{{1}}'.padEnd(16), '{{2}}'.padEnd(18), 'buttons'].join(
      ' | ',
    ),
  )
  for (const def of PLATFORM_REMINDER_TEMPLATES) {
    console.log(
      [
        def.name.padEnd(28),
        def.language.padEnd(6),
        'patientName'.padEnd(16),
        'appointmentWhen'.padEnd(18),
        def.buttons.map((b) => b.text).join(' / '),
      ].join(' | '),
    )
  }
  console.log('\n=== Contrato onboarding plataforma/superadmin ===')
  for (const def of PLATFORM_ONBOARDING_TEMPLATES) {
    console.log(
      `${def.name} [${def.language}] {{1}}=doctorName buttons=${def.buttons.length ? def.buttons.map((b) => b.text).join(' / ') : '(ninguno)'}`,
    )
  }
  console.log('')
}

async function ensureTemplates(accessToken, wabaId, defs, templates, actions, label) {
  for (const def of defs) {
    const existing = findTemplate(templates, def.name, def.language)
    const status = String(existing?.status || '').toUpperCase()

    if (status === 'APPROVED' || status === 'PENDING' || status === 'IN_APPEAL') {
      actions.push({ name: def.name, action: 'skip', status, group: label })
      console.log(`✓ ${def.name}: ya ${status} — omitir`)
      continue
    }

    if (status === 'REJECTED' || status === 'PAUSED' || status === 'DISABLED') {
      console.log(`… ${def.name}: ${status} — eliminar y recrear`)
      if (dryRun) {
        actions.push({ name: def.name, action: 'would_recreate', status, group: label })
        continue
      }
      const del = await deleteTemplateByName(accessToken, wabaId, def.name)
      if (!del.ok) {
        const err = del.raw?.error || {}
        console.error(
          `✗ No se pudo borrar ${def.name}: HTTP ${del.status} code=${err.code ?? '?'} ${err.message || ''}`,
        )
        actions.push({
          name: def.name,
          action: 'delete_failed',
          status,
          error: err.message,
          group: label,
        })
        continue
      }
    } else if (existing) {
      console.log(`… ${def.name}: status=${status || 'UNKNOWN'} — intentar crear de todos modos`)
    } else {
      console.log(`… ${def.name}: no existe — crear`)
    }

    if (dryRun) {
      actions.push({
        name: def.name,
        action: 'would_create',
        status: status || 'MISSING',
        group: label,
      })
      continue
    }

    const created = await createTemplate(accessToken, wabaId, def)
    if (!created.ok) {
      const err = created.raw?.error || {}
      console.error(
        `✗ Crear ${def.name} falló: HTTP ${created.status} code=${err.code ?? '?'} ${err.message || ''}`,
      )
      if (err.error_user_msg) console.error('  user_msg:', err.error_user_msg)
      actions.push({
        name: def.name,
        action: 'create_failed',
        status: status || 'MISSING',
        error: err.message,
        code: err.code,
        group: label,
      })
      continue
    }

    console.log(
      `✓ ${def.name}: enviada a revisión → id=${created.raw?.id || '?'} status=${created.raw?.status || 'PENDING'}`,
    )
    actions.push({
      name: def.name,
      action: 'created',
      status: created.raw?.status || 'PENDING',
      id: created.raw?.id || null,
      group: label,
    })
  }
}

function printStatusForDefs(templates, defs, title) {
  console.log(`\n=== ${title} ===`)
  const summary = []
  for (const def of defs) {
    const t = findTemplate(templates, def.name, def.language)
    const row = {
      name: def.name,
      language: def.language,
      status: t?.status || 'MISSING',
      id: t?.id || null,
      rejected_reason: t?.rejected_reason || null,
    }
    summary.push(row)
    console.log(
      `- ${row.name}: ${row.status}${row.rejected_reason ? ` (${row.rejected_reason})` : ''}`,
    )
  }
  return summary
}

async function main() {
  printMappingTable()

  const { phoneNumberId, accessToken, wabaId: envWaba } = getPlatformCredentials()
  if (!accessToken) {
    console.error('❌ Falta WHATSAPP_ACCESS_TOKEN (o META_WHATSAPP_TOKEN) en .env')
    process.exit(1)
  }
  if (!phoneNumberId && !envWaba) {
    console.error('❌ Falta WHATSAPP_PHONE_NUMBER_ID o WHATSAPP_WABA_ID en .env')
    process.exit(1)
  }

  console.log(`Graph API: ${GRAPH_VERSION}`)
  console.log(`Phone Number ID: ${phoneNumberId || '(no set)'}`)
  console.log(
    `Modo: ${listOnly ? 'list-only' : dryRun ? 'dry-run' : 'create-if-needed'}${onboardingOnly ? ' (onboarding-only)' : ''}`,
  )

  const { wabaId, source } = await resolveWabaId(accessToken, phoneNumberId, envWaba)
  console.log(`WABA_ID: ${wabaId} (source=${source})`)

  let templates = await listMessageTemplates(accessToken, wabaId)
  const targetDefs = onboardingOnly
    ? PLATFORM_ONBOARDING_TEMPLATES
    : [...PLATFORM_REMINDER_TEMPLATES, ...PLATFORM_ONBOARDING_TEMPLATES]

  const relevant = templates.filter((t) => targetDefs.some((d) => d.name === t.name))
  console.log('\n=== Plantillas actuales (objetivo) ===')
  if (!relevant.length) {
    console.log('(ninguna de las objetivo existe aún)')
  } else {
    for (const t of relevant) {
      console.log(
        `- ${t.name} [${t.language}] status=${t.status} category=${t.category || '?'} id=${t.id || '?'}`,
        t.rejected_reason ? `reason=${t.rejected_reason}` : '',
      )
    }
  }

  if (listOnly) {
    console.log('\n--list-only: no se crean plantillas.')
    return
  }

  const actions = []
  if (!onboardingOnly) {
    await ensureTemplates(
      accessToken,
      wabaId,
      PLATFORM_REMINDER_TEMPLATES,
      templates,
      actions,
      'reminders',
    )
  }
  await ensureTemplates(
    accessToken,
    wabaId,
    PLATFORM_ONBOARDING_TEMPLATES,
    templates,
    actions,
    'onboarding',
  )

  templates = await listMessageTemplates(accessToken, wabaId)
  const summary = []
  if (!onboardingOnly) {
    summary.push(...printStatusForDefs(templates, PLATFORM_REMINDER_TEMPLATES, 'Estado final recordatorios'))
  }
  summary.push(
    ...printStatusForDefs(templates, PLATFORM_ONBOARDING_TEMPLATES, 'Estado final onboarding'),
  )

  const approved = summary.filter((s) => String(s.status).toUpperCase() === 'APPROVED').length
  const pending = summary.filter((s) => String(s.status).toUpperCase() === 'PENDING').length
  const problems = summary.filter(
    (s) => s.status === 'MISSING' || String(s.status).toUpperCase() === 'REJECTED',
  )

  console.log('\nResumen:', { approved, pending, problems: problems.length, dryRun, onboardingOnly, actions })
  if (pending > 0) {
    console.log(
      'Nota: Meta suele dejar plantillas en PENDING hasta aprobación (minutos a horas).',
    )
    console.log('Reconsultar: node server/scripts/createPlatformTemplates.js --list-only')
    console.log(
      'Producción: mantener WHATSAPP_ONBOARDING_ENABLED=false mientras bienvenida_registro esté PENDING.',
    )
  }
  if (problems.length && !dryRun) process.exitCode = 2
}

main().catch((error) => {
  console.error('Fatal:', error instanceof Error ? error.message : error)
  process.exit(1)
})
