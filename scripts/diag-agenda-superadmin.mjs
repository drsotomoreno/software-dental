/**
 * Diagnóstico READ-ONLY: citas del Superadmin en prod (slim pull).
 * No imprime contraseñas, tokens ni nombres de pacientes.
 *
 *   node --env-file=.env scripts/diag-agenda-superadmin.mjs
 *   PUBLIC_BASE_URL=https://www.mihistoriadental.com node --env-file=.env scripts/diag-agenda-superadmin.mjs
 */
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const MASTER_EMAIL = 'doctormauriciosoto@gmail.com'
const CANONICAL = `clinic:${MASTER_EMAIL}`
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const base =
  process.env.PUBLIC_BASE_URL ||
  process.env.APP_PUBLIC_URL ||
  'https://www.mihistoriadental.com'

function loadPassword() {
  const fromEnv = String(process.env.SUPERADMIN_PASSWORD || '').trim()
  if (fromEnv) return fromEnv
  throw new Error('SUPERADMIN_PASSWORD no configurado en el entorno/.env')
}

function dayOf(apt) {
  const raw =
    apt?.payload?.startTime ||
    apt?.startTime ||
    apt?.payload?.start_time ||
    apt?.start_time ||
    ''
  return String(raw).slice(0, 10)
}

function isDeleted(apt) {
  return Boolean(apt?.deletedAt || apt?.payload?.deletedAt)
}

function summarizeAppointments(list) {
  const byDay = {}
  let active = 0
  let deleted = 0
  let missingStart = 0
  let missingColumn = 0
  const samples = []

  for (const apt of list) {
    const del = isDeleted(apt)
    if (del) deleted += 1
    else active += 1

    const day = dayOf(apt)
    if (!day) missingStart += 1
    else {
      byDay[day] = byDay[day] || { active: 0, deleted: 0 }
      byDay[day][del ? 'deleted' : 'active'] += 1
    }

    const columnId = apt?.payload?.columnId || apt?.columnId || null
    if (!del && !columnId) missingColumn += 1

    if (!del && samples.length < 8) {
      samples.push({
        day: day || null,
        columnId: columnId || null,
        hasSyncId: Boolean(apt?.syncId || apt?.id),
        clinicId: apt?.clinicId || apt?.payload?.clinicId || null,
        status: apt?.payload?.status || apt?.status || null,
        explicitDelete: apt?.payload?.explicitDelete === true || apt?.explicitDelete === true,
      })
    }
  }

  const daysSorted = Object.keys(byDay).sort()
  return {
    total: list.length,
    active,
    deleted,
    missingStart,
    missingColumn,
    dayCount: daysSorted.length,
    byDay,
    recentDays: daysSorted.slice(-14),
    samplesActive: samples,
  }
}

const out = {
  checkedAt: new Date().toISOString(),
  email: MASTER_EMAIL,
  canonicalClinic: CANONICAL,
  base,
  passwordConfigured: Boolean(String(process.env.SUPERADMIN_PASSWORD || '').trim()),
  passwordLength: String(process.env.SUPERADMIN_PASSWORD || '').trim().length,
}

try {
  const password = loadPassword()
  const loginRes = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email: MASTER_EMAIL, password }),
    signal: AbortSignal.timeout(25000),
  })
  const loginJson = await loginRes.json().catch(() => ({}))
  const token = loginJson.token || loginJson.accessToken || loginJson.data?.token || null
  out.login = {
    status: loginRes.status,
    ok: Boolean(loginRes.ok && token),
    code: loginJson.code || null,
    error: loginJson.error || null,
    is_superadmin: Boolean(loginJson.user?.is_superadmin),
    hasClinicId: Boolean(loginJson.user?.clinicId || loginJson.user?.clinica_id),
    // never include token
  }

  if (!token) {
    out.error = 'LOGIN_FAILED'
  } else {
    const pullRes = await fetch(`${base}/api/sync/pull?full=0`, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Client-Email': MASTER_EMAIL,
      },
      signal: AbortSignal.timeout(60000),
    })
    const pullJson = await pullRes.json().catch(() => ({}))
    const appointments = Array.isArray(pullJson.appointments) ? pullJson.appointments : []
    const columns = Array.isArray(pullJson.scheduleColumns) ? pullJson.scheduleColumns : []
    const blocks = Array.isArray(pullJson.scheduleBlocks) ? pullJson.scheduleBlocks : []
    const patients = Array.isArray(pullJson.patients) ? pullJson.patients : []

    const today = new Date()
    const ymd = (d) => d.toISOString().slice(0, 10)
    // Bogotá approx: UTC-5 — use local machine for "today" labels too
    const localToday = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const localYmd = `${localToday.getFullYear()}-${pad(localToday.getMonth() + 1)}-${pad(localToday.getDate())}`
    const yest = new Date(localToday)
    yest.setDate(yest.getDate() - 1)
    const localYesterday = `${yest.getFullYear()}-${pad(yest.getMonth() + 1)}-${pad(yest.getDate())}`

    out.pull = {
      status: pullRes.status,
      ok: pullRes.ok,
      slim: pullJson.slim === true,
      success: pullJson.success === true || pullJson.ok === true,
      code: pullJson.code || null,
      error: pullJson.error || null,
      patientCount: pullJson.patientCount ?? patients.length,
      appointmentCount: appointments.length,
      scheduleColumnCount: columns.length,
      scheduleBlockCount: blocks.length,
      activeColumns: columns.filter((c) => !c.deletedAt && !c.payload?.deletedAt).length,
    }

    out.appointments = summarizeAppointments(appointments)
    out.focus = {
      localToday: localYmd,
      localYesterday,
      utcToday: ymd(today),
      activeToday: out.appointments.byDay[localYmd]?.active || 0,
      activeYesterday: out.appointments.byDay[localYesterday]?.active || 0,
      deletedToday: out.appointments.byDay[localYmd]?.deleted || 0,
      deletedYesterday: out.appointments.byDay[localYesterday]?.deleted || 0,
    }

    // Hypothesis hints (no PII)
    const hints = []
    if (out.pull.appointmentCount === 0) {
      hints.push('SERVER_EMPTY: slim pull devolvió 0 citas — push no llegó o meta stale')
    } else if (out.focus.activeYesterday > 0 && out.focus.activeToday === 0) {
      hints.push(
        'UI_DAY_FILTER: hay citas de ayer en servidor; la agenda abre en HOY — navegar a ayer',
      )
    } else if (out.focus.activeYesterday === 0 && out.focus.activeToday === 0) {
      hints.push('NO_RECENT_ACTIVE: sin citas activas ayer/hoy en el bucket canónico')
    }
    if (out.appointments.missingColumn > 0) {
      hints.push(`ORPHAN_COLUMN: ${out.appointments.missingColumn} citas activas sin columnId`)
    }
    if (out.pull.activeColumns === 0 && out.pull.appointmentCount > 0) {
      hints.push('NO_CHAIRS: citas presentes pero 0 sillas activas — grid vacío hasta heal')
    }
    out.hints = hints
  }
} catch (error) {
  out.error = String(error?.message || error)
}

const report = join(root, 'scripts/diag-agenda-superadmin.out.json')
writeFileSync(report, JSON.stringify(out, null, 2))
console.log(JSON.stringify(out, null, 2))
console.log(`\nWrote ${report}`)
