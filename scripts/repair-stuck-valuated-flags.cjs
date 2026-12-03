/**
 * Soporte: lista (y opcionalmente repara) pacientes valuationOnly=true
 * que ya tienen clinicalDraft rico o phase TRATAMIENTO_ACEPTADO inconsistente.
 *
 * Uso en EC2:
 *   node scripts/repair-stuck-valuated-flags.cjs              # solo listado
 *   node scripts/repair-stuck-valuated-flags.cjs --apply      # reparar
 *   node scripts/repair-stuck-valuated-flags.cjs --doc=1007898294 --apply
 */
const fs = require('node:fs')
const path = require('node:path')
const { Client } = require('pg')

function loadEnv(file) {
  if (!fs.existsSync(file)) return
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq < 1) continue
    const key = trimmed.slice(0, eq).trim()
    let value = trimmed.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    if (!process.env[key]) process.env[key] = value
  }
}

function parseArgs(argv) {
  const out = { apply: false, doc: '' }
  for (const arg of argv.slice(2)) {
    if (arg === '--apply') out.apply = true
    if (arg.startsWith('--doc=')) out.doc = arg.slice(6).trim()
  }
  return out
}

function anamnesisRich(an) {
  if (!an || typeof an !== 'object') return false
  if (String(an.chiefComplaint || '').trim()) return true
  if (an.allergiesNoReporta || an.systemicDiseasesNoReporta) return true
  return false
}

function budgetRich(items) {
  return Array.isArray(items) && items.some((item) => String(item?.procedure || '').trim())
}

async function main() {
  const args = parseArgs(process.argv)
  const appDir = fs.existsSync('/home/ubuntu/software-dental/.env')
    ? '/home/ubuntu/software-dental'
    : process.cwd()
  loadEnv(path.join(appDir, '.env'))

  const client = new Client({ connectionString: process.env.DATABASE_URL, statement_timeout: 60000 })
  await client.connect()

  const store = await client.query(`SELECT value FROM app_json_store WHERE key = 'clinical-sync'`)
  const value = store.rows[0]?.value
  if (!value?.clinics) throw new Error('clinical-sync vacío')

  const stuck = []
  for (const [clinicId, clinic] of Object.entries(value.clinics)) {
    const patients = clinic?.patients || {}
    for (const [syncId, record] of Object.entries(patients)) {
      const payload = record?.payload || {}
      if (payload.valuationOnly !== true && payload.valuationOnly !== 'true') continue
      if (args.doc && String(payload.documentNumber || '') !== args.doc) continue

      const chart = await client.query(
        `SELECT clinical_revision,
                chart_data->'draft'->'payload'->'clinicalDraft' AS clinical,
                chart_data->'draft'->'payload'->'valuationDraft' AS valuation
           FROM patient_clinical_charts
          WHERE clinica_id = $1 AND patient_sync_id = $2`,
        [clinicId, syncId],
      )
      const row = chart.rows[0]
      const clinical = row?.clinical
      const valuation = row?.valuation
      const hasClinical =
        clinical &&
        typeof clinical === 'object' &&
        (anamnesisRich(clinical.anamnesis) || budgetRich(clinical.budgetItems))
      const hasValuation =
        valuation &&
        typeof valuation === 'object' &&
        (anamnesisRich(valuation.anamnesis) || budgetRich(valuation.budgetItems))
      const inconsistentPhase = payload.phase === 'TRATAMIENTO_ACEPTADO'
      if (!hasClinical && !hasValuation && !inconsistentPhase) continue

      stuck.push({
        clinicId,
        syncId,
        documentNumber: payload.documentNumber || '',
        name: `${payload.firstName || ''} ${payload.lastName || ''}`.trim(),
        phase: payload.phase || '',
        hasClinical: Boolean(hasClinical),
        hasValuation: Boolean(hasValuation),
        inconsistentPhase,
        revision: row?.clinical_revision ?? null,
      })
    }
  }

  console.log(JSON.stringify({ count: stuck.length, apply: args.apply, stuck }, null, 2))

  if (!args.apply || stuck.length === 0) {
    await client.end()
    return
  }

  const now = new Date().toISOString()
  for (const item of stuck) {
    const patient = value.clinics[item.clinicId].patients[item.syncId]
    patient.updatedAt = now
    patient.payload = {
      ...patient.payload,
      valuationOnly: false,
      phase: item.inconsistentPhase ? 'TRATAMIENTO_ACEPTADO' : 'TRATAMIENTO_ACEPTADO',
      treatmentCompleted: false,
      updatedAt: now,
    }
  }

  await client.query(
    `UPDATE app_json_store SET value = $1::jsonb, updated_at = NOW() WHERE key = 'clinical-sync'`,
    [JSON.stringify(value)],
  )

  const syncFile = path.join(appDir, 'server/data/clinical-sync.json')
  if (fs.existsSync(syncFile)) {
    const disk = JSON.parse(fs.readFileSync(syncFile, 'utf8'))
    for (const item of stuck) {
      const patient = disk?.clinics?.[item.clinicId]?.patients?.[item.syncId]
      if (!patient?.payload) continue
      patient.updatedAt = now
      patient.payload = {
        ...patient.payload,
        valuationOnly: false,
        phase: 'TRATAMIENTO_ACEPTADO',
        treatmentCompleted: false,
        updatedAt: now,
      }
    }
    const tmp = `${syncFile}.repair-stuck-tmp`
    fs.writeFileSync(tmp, JSON.stringify(disk))
    fs.renameSync(tmp, syncFile)
  }

  try {
    require('child_process').execFileSync(
      'node',
      ['--max-old-space-size=1536', 'scripts/build-clinical-sync-meta.cjs'],
      { cwd: appDir, stdio: 'inherit' },
    )
  } catch (error) {
    console.error('meta rebuild warning:', error.message)
  }

  console.log(JSON.stringify({ repaired: stuck.length, updatedAt: now }, null, 2))
  await client.end()
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
