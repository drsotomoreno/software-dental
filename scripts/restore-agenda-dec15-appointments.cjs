#!/usr/bin/env node
/**
 * Restaura las 13 citas soft-deleted del 2026-12-15 en el cubo Superadmin.
 * Solo limpia deletedAt / explicitDelete; no toca .bak-protegidos.
 *
 *   node --max-old-space-size=1536 scripts/restore-agenda-dec15-appointments.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const CANONICAL = 'clinic:doctormauriciosoto@gmail.com'
const TARGET_DAY = '2026-12-15'
/** SyncIds confirmados en diagnóstico 2026-12-16 (13 citas del 15). */
const TARGET_SYNC_IDS = new Set([
  '01d9ac66-fc80-456c-a3a1-7e3c4a6fd210',
  'e29c00ea-7dde-4e72-ac26-b9f78d251d4c',
  '0c31a91e-f35e-4b07-82f3-bbaec5813176',
  '235170b4-66ac-4371-835d-2d4593a0b88e',
  '05fc49b4-8f4d-43a7-8ed1-701d3df55ba8',
  'cf21f2a1-09b0-4daf-a313-72854177bdb2',
  'c09436a4-55b0-4af7-b488-1ee136b756ea',
  '3765a7d2-e156-4897-875e-300e2aba5d87',
  '13c29ffd-98da-4b15-8270-c89aeefbf76b',
  '2b4fd8ed-fcb2-4ea3-b4e5-627b32960e54',
  '31d5379e-3794-48af-98c1-c11d1efa2819',
  '8f69c46e-d56e-4200-9dc2-cae6c53787e2',
  'c75d3c7e-ccca-410b-99e1-da91508b5a8e',
])

function resolveSyncPath() {
  const candidates = [
    process.env.CLINICAL_SYNC_PATH,
    path.resolve(process.cwd(), 'server/data/clinical-sync.json'),
    '/home/ubuntu/software-dental/server/data/clinical-sync.json',
    '/var/www/mihistoriadental/server/data/clinical-sync.json',
  ].filter(Boolean)
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }
  throw new Error('clinical-sync.json no encontrado')
}

function atomicWrite(filePath, value) {
  const tmp = `${filePath}.tmp-${process.pid}`
  fs.writeFileSync(tmp, typeof value === 'string' ? value : JSON.stringify(value))
  fs.renameSync(tmp, filePath)
}

function dayOf(apt) {
  const p = apt?.payload && typeof apt.payload === 'object' ? apt.payload : {}
  return String(p.startTime || apt.startTime || '').slice(0, 10)
}

function main() {
  const syncPath = resolveSyncPath()
  console.log(`SOURCE=${syncPath}`)

  const store = JSON.parse(fs.readFileSync(syncPath, 'utf8'))
  const clinic = store?.clinics?.[CANONICAL]
  if (!clinic?.appointments || typeof clinic.appointments !== 'object') {
    throw new Error(`Cubo ${CANONICAL} sin appointments`)
  }

  const now = new Date().toISOString()
  const restored = []
  const skipped = []

  for (const [key, apt] of Object.entries(clinic.appointments)) {
    if (!apt || typeof apt !== 'object') continue
    const syncId = String(apt.syncId || apt.id || key)
    const day = dayOf(apt)
    if (day !== TARGET_DAY) continue
    if (!TARGET_SYNC_IDS.has(syncId)) {
      skipped.push({ syncId, day, reason: 'not_in_target_set' })
      continue
    }

    const payload =
      apt.payload && typeof apt.payload === 'object' ? { ...apt.payload } : {}
    const previousDeletedAt = apt.deletedAt || payload.deletedAt || null
    const wasDeleted = Boolean(previousDeletedAt)
    if (!wasDeleted) {
      skipped.push({ syncId, day, reason: 'already_active' })
      continue
    }

    delete payload.explicitDelete
    payload.deletedAt = null
    payload.updatedAt = now

    const next = {
      ...apt,
      syncId,
      deletedAt: null,
      pendingSync: false,
      updatedAt: now,
      serverUpdatedAt: now,
      payload,
    }
    delete next.explicitDelete

    clinic.appointments[key] = next
    restored.push({
      syncId,
      day,
      startTime: String(payload.startTime || '').slice(0, 19) || null,
      columnId: payload.columnId || apt.columnId || null,
      previousDeletedAt,
    })
  }

  if (restored.length === 0) {
    console.log(
      JSON.stringify(
        { ok: false, error: 'NO_RESTORED', targetCount: TARGET_SYNC_IDS.size, skipped },
        null,
        2,
      ),
    )
    process.exit(2)
  }

  // Backup puntual (no es .bak-20261112 protegido).
  const stamp = now.replace(/[:.]/g, '-')
  const bakPath = `${syncPath}.bak-restore-dec15-${stamp}`
  fs.copyFileSync(syncPath, bakPath)

  atomicWrite(syncPath, store)

  // Regenerar meta con el script canónico (pacientes+citas+sillas+bloqueos).
  const metaScript = path.resolve(path.dirname(syncPath), '../../scripts/build-clinical-sync-meta.cjs')
  const metaCandidates = [
    path.resolve(process.cwd(), 'scripts/build-clinical-sync-meta.cjs'),
    '/home/ubuntu/software-dental/scripts/build-clinical-sync-meta.cjs',
    '/var/www/mihistoriadental/scripts/build-clinical-sync-meta.cjs',
    metaScript,
  ]
  const metaPath = metaCandidates.find((p) => fs.existsSync(p))
  if (!metaPath) throw new Error('build-clinical-sync-meta.cjs no encontrado')
  const metaRun = spawnSync(process.execPath, ['--max-old-space-size=1536', metaPath], {
    env: { ...process.env, CLINICAL_SYNC_PATH: syncPath },
    encoding: 'utf8',
  })
  if (metaRun.status !== 0) {
    console.error(metaRun.stderr || metaRun.stdout)
    throw new Error('build-clinical-sync-meta falló')
  }

  // Verificación post-restore
  const verify = JSON.parse(fs.readFileSync(syncPath, 'utf8'))
  const apts = Object.values(verify.clinics?.[CANONICAL]?.appointments || {})
  let activeDec15 = 0
  let deletedDec15 = 0
  for (const apt of apts) {
    if (dayOf(apt) !== TARGET_DAY) continue
    const p = apt.payload || {}
    if (apt.deletedAt || p.deletedAt) deletedDec15 += 1
    else activeDec15 += 1
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        bakPath,
        restoredCount: restored.length,
        expected: TARGET_SYNC_IDS.size,
        restored,
        skipped,
        verify: { activeDec15, deletedDec15 },
        metaStdout: String(metaRun.stdout || '').trim().slice(0, 500),
      },
      null,
      2,
    ),
  )

  if (restored.length !== TARGET_SYNC_IDS.size) process.exit(3)
  if (activeDec15 < TARGET_SYNC_IDS.size) process.exit(4)
}

main()
