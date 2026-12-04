/**
 * Unificación segura de la cuenta maestra en subscription-users.
 * Conserva créditos WA en clinicas 9f65851e-…; no toca usuarios.is_superadmin.
 */
export const MASTER_EMAIL = 'doctormauriciosoto@gmail.com'
export const MASTER_CANONICAL_USER_ID = '309774e4-f1da-4c17-b7e2-d9425f44735e'
export const MASTER_CANONICAL_CLINIC_ID = '9f65851e-40a3-972d-dcea-ce65116db776'
export const MASTER_ARCHIVE_USER_IDS = Object.freeze([
  '5a6c704a-e4ff-4d5c-b959-8ee558f70db4',
  'd82b3067-b3be-4081-9732-bf3747ffe936',
])

function normalizeEmail(email) {
  return String(email ?? '')
    .trim()
    .toLowerCase()
}

export function isArchivedSubscriptionUser(user) {
  return user?.archived === true
}

function masterScore(user) {
  let score = 0
  if (String(user?.id) === MASTER_CANONICAL_USER_ID) score += 1000
  if (String(user?.clinicId || '') === MASTER_CANONICAL_CLINIC_ID) score += 200
  if (String(user?.repsCode || '').trim()) score += 50
  if (String(user?.rethusNumber || user?.registro_rethus || '').trim()) score += 50
  if (String(user?.clinicName || '').trim()) score += 10
  if (String(user?.nombre || '').trim()) score += 5
  return score
}

/** Elige el registro maestro visible (no archivado). */
export function pickCanonicalMasterUser(users) {
  const masters = (Array.isArray(users) ? users : []).filter(
    (user) =>
      normalizeEmail(user?.email) === MASTER_EMAIL && !isArchivedSubscriptionUser(user),
  )
  if (masters.length === 0) return null
  const preferred = masters.find((user) => String(user.id) === MASTER_CANONICAL_USER_ID)
  if (preferred) return preferred
  return [...masters].sort((left, right) => masterScore(right) - masterScore(left))[0]
}

/**
 * Marca duplicados conocidos como archived + mergedInto.
 * No borra filas. Refuerza clinicId/REPS/ReTHUS del canónico si faltan.
 * @returns {{ changed: boolean, archivedIds: string[], canonicalId: string|null, users: object[] }}
 */
export function archiveMasterDuplicateUsers(users) {
  const list = Array.isArray(users) ? users.map((user) => ({ ...user })) : []
  const archiveSet = new Set(MASTER_ARCHIVE_USER_IDS.map(String))
  const hasCanonical = list.some((user) => String(user.id) === MASTER_CANONICAL_USER_ID)
  const archivedIds = []
  let changed = false
  const now = new Date().toISOString()

  for (const user of list) {
    if (normalizeEmail(user.email) !== MASTER_EMAIL) continue
    const id = String(user.id || '')

    if (id === MASTER_CANONICAL_USER_ID) {
      if (user.archived === true) {
        user.archived = false
        delete user.mergedInto
        delete user.archivedAt
        changed = true
      }
      if (String(user.clinicId || '') !== MASTER_CANONICAL_CLINIC_ID) {
        user.clinicId = MASTER_CANONICAL_CLINIC_ID
        changed = true
      }
      if (!String(user.repsCode || '').trim()) {
        const donor = list.find(
          (row) =>
            normalizeEmail(row.email) === MASTER_EMAIL &&
            String(row.repsCode || '').trim(),
        )
        if (donor?.repsCode) {
          user.repsCode = donor.repsCode
          changed = true
        }
      }
      if (!String(user.rethusNumber || user.registro_rethus || '').trim()) {
        const donor = list.find(
          (row) =>
            normalizeEmail(row.email) === MASTER_EMAIL &&
            String(row.rethusNumber || row.registro_rethus || '').trim(),
        )
        if (donor) {
          user.rethusNumber = donor.rethusNumber || donor.registro_rethus
          changed = true
        }
      }
      continue
    }

    // Sin canónico en el almacén: no archivar (evitar quedarse sin maestro).
    if (!hasCanonical && !archiveSet.has(id)) continue
    if (!hasCanonical) continue

    if (user.archived === true && String(user.mergedInto || '') === MASTER_CANONICAL_USER_ID) {
      continue
    }
    user.archived = true
    user.mergedInto = MASTER_CANONICAL_USER_ID
    user.archivedAt = user.archivedAt || now
    archivedIds.push(id)
    changed = true
  }

  const canonical = list.find((user) => String(user.id) === MASTER_CANONICAL_USER_ID) || null

  return {
    changed,
    archivedIds: [...new Set(archivedIds)],
    canonicalId: canonical ? MASTER_CANONICAL_USER_ID : pickCanonicalMasterUser(list)?.id || null,
    users: list,
  }
}

/**
 * Remapea sesiones de ids archivados al canónico (sin borrar historial de users).
 */
export function remapSessionsToCanonicalMaster(sessions, archivedIds, canonicalId = MASTER_CANONICAL_USER_ID) {
  const blocked = new Set((archivedIds || []).map(String))
  if (!blocked.size || !canonicalId) {
    return { changed: false, sessions: Array.isArray(sessions) ? sessions : [] }
  }
  let changed = false
  const next = (Array.isArray(sessions) ? sessions : []).map((session) => {
    if (!blocked.has(String(session?.userId || ''))) return session
    changed = true
    return { ...session, userId: canonicalId }
  })
  return { changed, sessions: next }
}
