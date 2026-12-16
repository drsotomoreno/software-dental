#!/usr/bin/env node
/**
 * Restaura citas soft-deleted de un día (yyyy-MM-dd) en el cubo Superadmin.
 * Sin lista de syncIds: todas las del día con deletedAt / explicitDelete.
 *
 *   TARGET_DAY=2026-12-17 node --max-old-space-size=1536 scripts/restore-agenda-day-appointments.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const CANONICAL = 'clinic:doctormauriciosoto@gmail.com'
const TARGET_DAY = String(process.env.TARGET_DAY || process.argv[2] || '').trim()

if (!/^\d{4}-\d{2}-\d{2}$/.test(TARGET_DAY)) {
  console.error('Uso: TARGET_DAY=YYYY-MM-DD node scripts/restore-agenda-day-appointments.cjs')
  process.exit(1)
}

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
  console.log(`SOURCE=${syncPath} TARGET_DAY=${TARGET_DAY}`)

  const store = JSON.parse(fs.readFileSync(syncPath, 'utf8'))
  const clinic = store?.clinics?.[CANONICAL]
  if (!clinic?.appointments || typeof clinic.appointments !== 'object') {
    throw new Error(`Cubo ${CANONICAL} sin appointments`)
  }

  const now = new Date().toISOString()
  const restored = []
  const alreadyActive = []

  for (const [key, apt] of Object.entries(clinic.appointments)) {
    if (!apt || typeof apt !== 'object') continue
    if (dayOf(apt) !== TARGET_DAY) continue

    const syncId = String(apt.syncId || apt.id || key)
    const payload =
      apt.payload && typeof apt.payload === 'object' ? { ...apt.payload } : {}
    const previousDeletedAt = apt.deletedAt || payload.deletedAt || null
    if (!previousDeletedAt) {
      alreadyActive.push({
        syncId,
        startTime: String(payload.startTime || '').slice(0, 19) || null,
      })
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
      startTime: String(payload.startTime || '').slice(0, 19) || null,
      columnId: payload.columnId || apt.columnId || null,
      previousDeletedAt,
    })
  }

  if (restored.length === 0) {
    console.log(
      JSON.stringify(
        {
          ok: false,
          error: 'NO_DELETED_FOR_DAY',
          targetDay: TARGET_DAY,
          alreadyActiveCount: alreadyActive.length,
          alreadyActive,
        },
        null,
        2,
      ),
    )
    process.exit(2)
  }

  const stamp = now.replace(/[:.]/g, '-')
  const bakPath = `${syncPath}.bak-restore-${TARGET_DAY}-${stamp}`
  fs.copyFileSync(syncPath, bakPath)
  atomicWrite(syncPath, store)

  const metaCandidates = [
    path.resolve(process.cwd(), 'scripts/build-clinical-sync-meta.cjs'),
    '/home/ubuntu/software-dental/scripts/build-clinical-sync-meta.cjs',
    '/var/www/mihistoriadental/scripts/build-clinical-sync-meta.cjs',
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

  const verify = JSON.parse(fs.readFileSync(syncPath, 'utf8'))
  const apts = Object.values(verify.clinics?.[CANONICAL]?.appointments || {})
  let active = 0
  let deleted = 0
  for (const apt of apts) {
    if (dayOf(apt) !== TARGET_DAY) continue
    const p = apt.payload || {}
    if (apt.deletedAt || p.deletedAt) deleted += 1
    else active += 1
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        targetDay: TARGET_DAY,
        bakPath,
        restoredCount: restored.length,
        alreadyActiveCount: alreadyActive.length,
        restored,
        verify: { active, deleted },
        metaStdout: String(metaRun.stdout || '').trim().slice(0, 500),
      },
      null,
      2,
    ),
  )

  if (deleted > 0) process.exit(4)
}

main()
