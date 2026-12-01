/**
 * Identidad de paciente y valoración.
 * Un id `kiosk-…` es alias de origen, no una segunda persona.
 * El pull masivo no transporta los cuerpos de valuationDraft (anti-OOM);
 * la hidratación de una ficha sí los resuelve por cualquiera de estas llaves.
 */

import { clinicalDocumentRichness, clinicalFormHasContent } from './clinicalRecordGuard.js'

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function collapseName(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function isKioskOriginId(value) {
  return /^kiosk-[0-9a-f-]{8,}$/i.test(String(value || '').trim())
}

export function isCanonicalUuid(value) {
  const id = String(value || '').trim()
  return UUID_RE.test(id) && !isKioskOriginId(id)
}

export function isSyntheticSyncDocument(value) {
  return /^SYNC-/i.test(String(value || '').trim())
}

/**
 * Separa nombre y apellidos sin duplicar el nombre completo.
 * Cuatro o más palabras: los dos últimos tokens son apellidos.
 * Tres: un nombre y dos apellidos. Dos: nombre y apellido.
 */
export function splitFullName(firstName, lastName) {
  const first = collapseName(firstName)
  const last = collapseName(lastName)
  if (last && first && first.toLowerCase() !== last.toLowerCase() && endsWithName(first, last)) {
    const stripped = first.slice(0, first.length - last.length).trim()
    if (stripped) return { firstName: stripped, lastName: last }
  }
  if (!last || first.toLowerCase() === last.toLowerCase()) {
    return splitTokens(first || last)
  }
  return { firstName: first, lastName: last }
}

function endsWithName(full, suffix) {
  const hay = full.toLowerCase()
  const needle = suffix.toLowerCase()
  return hay.endsWith(needle) && (hay.length === needle.length || hay[hay.length - needle.length - 1] === ' ')
}

function splitTokens(value) {
  const tokens = collapseName(value).split(' ').filter(Boolean)
  if (tokens.length >= 4) {
    return {
      firstName: tokens.slice(0, -2).join(' '),
      lastName: tokens.slice(-2).join(' '),
    }
  }
  if (tokens.length === 3) {
    return { firstName: tokens[0], lastName: tokens.slice(1).join(' ') }
  }
  if (tokens.length === 2) {
    return { firstName: tokens[0], lastName: tokens[1] }
  }
  if (tokens.length === 1) {
    return { firstName: tokens[0], lastName: tokens[0] }
  }
  return { firstName: '', lastName: '' }
}

/** Fecha de nacimiento canónica. Vacío si no es un día real. */
export function normalizeBirthDate(value) {
  const raw = String(value || '').trim()
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) return ''
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1900 || year > 2100) return ''
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return ''
  }
  return `${match[1]}-${match[2]}-${match[3]}`
}

/**
 * Un `kiosk-…` sin cédula real no puede crear `SYNC-kiosk-…`.
 * Con cédula real se enlaza a la ficha, no se inventa otra persona.
 */
export function shouldRefuseKioskGhost(syncId, documentNumber) {
  if (!isKioskOriginId(syncId)) return false
  const doc = String(documentNumber || '').trim()
  return !doc || isSyntheticSyncDocument(doc)
}

/**
 * Si ya hay UUID y llega el alias de tableta, el UUID sigue siendo la ficha.
 * El id de kiosco queda en kioskOriginId.
 */
export function linkPatientSyncIdentity(localSyncId, remoteSyncId, localOriginId) {
  const local = String(localSyncId || '').trim()
  const remote = String(remoteSyncId || '').trim()
  const origin = String(localOriginId || '').trim()
  if (isCanonicalUuid(local) && isKioskOriginId(remote)) {
    return { syncId: local, kioskOriginId: origin || remote }
  }
  if (isKioskOriginId(local) && isCanonicalUuid(remote)) {
    return { syncId: remote, kioskOriginId: origin || local }
  }
  if (isKioskOriginId(remote) && !local) {
    return { syncId: remote, kioskOriginId: origin || remote }
  }
  if (isKioskOriginId(local) && !remote) {
    return { syncId: local, kioskOriginId: origin || local }
  }
  return { syncId: remote || local, kioskOriginId: origin || undefined }
}

export function draftAliasKeys(identity) {
  const source = identity && typeof identity === 'object' ? identity : {}
  const values = [
    source.clinicalRecordId,
    source.patientSyncId,
    source.syncId,
    source.kioskOriginId,
    source.patientId,
    source.id,
    source.localId,
    source.documentNumber,
    source.routeId,
  ]
  return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))]
}

function draftStamp(row) {
  const revision = Number(row?.clinicalRevision || row?.payload?.clinicalRevision || 0)
  const updated = String(row?.clinicalUpdatedAt || row?.updatedAt || row?.payload?.updatedAt || '')
  return { revision: Number.isFinite(revision) ? revision : 0, updated }
}

function draftHasBody(row) {
  if (!row || typeof row !== 'object') return false
  const payload = row.payload && typeof row.payload === 'object' ? row.payload : row
  return (
    clinicalFormHasContent(payload.valuationDraft) ||
    clinicalFormHasContent(payload.clinicalDraft) ||
    clinicalFormHasContent(payload)
  )
}

/** La revisión más alta con contenido gana. Un cascarón más nuevo no tapa la valoración. */
export function pickNewestConsistentDraft(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row === 'object')
  if (list.length === 0) return null
  const ranked = [...list].sort((left, right) => {
    const a = draftStamp(left)
    const b = draftStamp(right)
    if (b.revision !== a.revision) return b.revision - a.revision
    return b.updated.localeCompare(a.updated)
  })
  return ranked.find((row) => draftHasBody(row)) || ranked[0]
}

/**
 * El primer pintado vacío o parcial no descarta una valoración más completa
 * si el usuario todavía no editó esa pantalla.
 */
export function shouldAdoptIncomingValuation(current, incoming, dirty) {
  if (!incoming || typeof incoming !== 'object') return false
  if (!current || typeof current !== 'object') return true
  if (dirty) return false
  const currentRevision = Number(current.clinicalRevision || 0)
  const incomingRevision = Number(incoming.clinicalRevision || 0)
  if (incomingRevision > currentRevision && incomingRevision > 0) return true
  const currentRichness = clinicalDocumentRichness(current)
  const incomingRichness = clinicalDocumentRichness(incoming)
  if (incomingRichness > currentRichness) return true
  if (!clinicalFormHasContent(current) && clinicalFormHasContent(incoming)) return true
  const currentUpdated = String(current.clinicalUpdatedAt || current.updatedAt || '')
  const incomingUpdated = String(incoming.clinicalUpdatedAt || incoming.updatedAt || '')
  if (incomingUpdated && incomingUpdated > currentUpdated && incomingRichness >= currentRichness) {
    return true
  }
  return false
}
