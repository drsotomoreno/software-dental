import { db } from '@/db/database'
import { getStoredApiAuth } from '@/services/apiAuthService'
import {
  flushPendingClinicalDraft,
  getCurrentClinicId,
  setClinicalSyncDirtyListener,
  withRemotePullLock,
} from '@/services/clinicalSyncState'
import type { Appointment, ScheduleColumn } from '@/types/appointment'
import type { ClinicalSyncRecord } from '@/types/clinicalSync'
import type { Patient } from '@/types/patient'
import type { ScheduleBlock } from '@/types/scheduleBlock'
import { assignPatientSyncId, generateId } from '@/utils'
import {
  isKioskOriginId,
  linkPatientSyncIdentity,
  normalizeBirthDate,
  shouldRefuseKioskGhost,
} from '../../shared/patientIdentity.js'
import { conservarFechaApertura } from '../../shared/patientOpenedAt.js'
import { preserveOmittedLocalFields } from '../../shared/clinicalSyncMerge.js'
import {
  agendaEntityDisplayName,
  deliverAgendaRecord,
  isExplicitAgendaDelete,
} from '../../shared/agendaAppointmentMerge.js'
import { renderCitas, syncCitasToLocalStorage } from '@/utils/agendaStorage'
import {
  applyClinicSnapshot,
  pushClinicSnapshotLocal,
  readCachedClinicPull,
} from '@/services/clinicSnapshotSync'

declare global {
  interface Window {
    __doctorSEOClinicPull?: import('@/types/clinicalSync').ClinicalSyncPullResponse
    __doctorSEOApplyClinicPull?: (payload: import('@/types/clinicalSync').ClinicalSyncPullResponse) => Promise<boolean>
    __doctorSEOForceClinicPull?: (
      token: string,
      user?: { clinicId?: string; id?: string; email?: string; documentNumber?: string } | null,
    ) => Promise<boolean>
  }
}

/** Antes 2s: martillaba clinical-sync.json (~160MB) y OOMeaba EC2 → 502 en Drive. */
const POLL_MS = 60_000
const DIRTY_DEBOUNCE_MS = 2_500
/** Cada fetch de sync: 12s. Evita inFlight colgado y UI congelada. */
export const CLINICAL_SYNC_FETCH_TIMEOUT_MS = 12_000
/** Login / rehidratación: payload completo (~100 pacientes) puede superar 12s. */
const CLINICAL_SYNC_LOGIN_FETCH_TIMEOUT_MS = 60_000
const CLINICAL_SYNC_CYCLE_TIMEOUT_MS = 36_000
const CLINICAL_SYNC_LOGIN_CYCLE_TIMEOUT_MS = 90_000

/** Pausas (p. ej. subida Drive): no disparar /clinical ni /push. */
const clinicalSyncPauseReasons = new Set<string>()
let dirtyTimer: number | null = null

export function pauseClinicalSync(reason = 'manual'): void {
  clinicalSyncPauseReasons.add(String(reason || 'manual'))
  if (typeof window !== 'undefined' && dirtyTimer) {
    window.clearTimeout(dirtyTimer)
    dirtyTimer = null
  }
}

export function resumeClinicalSync(reason = 'manual'): void {
  clinicalSyncPauseReasons.delete(String(reason || 'manual'))
}

export function isClinicalSyncPaused(): boolean {
  return clinicalSyncPauseReasons.size > 0
}

const LOCAL_ONLY_KEYS = new Set(['id', 'pendingSync', 'lastSyncedAt'])
const HEAVY_BINARY_KEYS = new Set([
  'dataUrl',
  'dataBase64',
  'base64',
  'fileData',
  'arrayBuffer',
  'blob',
  'data',
  'buffer',
  'bytes',
])

const MAX_INLINE_BINARY_CHARS = 50 * 1024

function stripHeavyBinaryFields(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((row) => stripHeavyBinaryFields(row))
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (HEAVY_BINARY_KEYS.has(key) || LOCAL_ONLY_KEYS.has(key)) continue
    if (
      typeof entry === 'string' &&
      entry.length > MAX_INLINE_BINARY_CHARS &&
      (/^data:/i.test(entry) || /^[A-Za-z0-9+/=\s]{256,}/.test(entry.slice(0, 80)))
    ) {
      continue
    }
    out[key] = entry && typeof entry === 'object' ? stripHeavyBinaryFields(entry) : entry
  }
  return out
}

export const CLINICAL_SYNC_POLL_MS = POLL_MS

function stampOf(
  value:
    | { updatedAt?: string; deletedAt?: string | null; serverUpdatedAt?: string | null }
    | ClinicalSyncRecord,
): number {
  const deleted = Date.parse('deletedAt' in value ? String(value.deletedAt || '') : '') || 0
  const updated = Date.parse(String(value.updatedAt || '')) || 0
  const server =
    Date.parse(
      String(
        (value as { serverUpdatedAt?: string | null }).serverUpdatedAt || '',
      ),
    ) || 0
  return Math.max(deleted, updated, server)
}

function identityHeaders() {
  const auth = getStoredApiAuth()
  return {
    ...(auth?.token ? { Authorization: `Bearer ${auth.token}` } : {}),
    ...(auth?.user?.email ? { 'X-Client-Email': String(auth.user.email) } : {}),
    ...(auth?.user?.id ? { 'X-Client-User-Id': String(auth.user.id) } : {}),
    ...(auth?.user?.documentNumber
      ? { 'X-Client-Document': String(auth.user.documentNumber) }
      : {}),
  }
}

async function syncFetch(
  url: string,
  init?: RequestInit & { timeoutMs?: number },
) {
  const { timeoutMs, ...fetchInit } = init ?? {}
  // keepalive + AbortSignal se pelean en unload; no abortar esos envíos.
  const useKeepalive = Boolean(fetchInit.keepalive)
  const controller = useKeepalive ? null : new AbortController()
  const timer = useKeepalive
    ? null
    : globalThis.setTimeout(
        () => controller?.abort(),
        typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : CLINICAL_SYNC_FETCH_TIMEOUT_MS,
      )
  const parentSignal = fetchInit.signal
  const onParentAbort = () => controller?.abort()
  if (controller && parentSignal) {
    if (parentSignal.aborted) controller.abort()
    else parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }
  try {
    const response = await fetch(url, {
      ...fetchInit,
      ...(controller ? { signal: controller.signal } : { signal: undefined }),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...identityHeaders(),
        ...(fetchInit.headers ?? {}),
      },
    })
    const payload = await response.json().catch(() => ({}))
    return { response, payload }
  } finally {
    if (timer != null) globalThis.clearTimeout(timer)
    parentSignal?.removeEventListener('abort', onParentAbort)
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      reject(new Error(`${label} superó ${Math.round(ms / 1000)}s`))
    }, ms)
    promise.then(
      (value) => {
        globalThis.clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        globalThis.clearTimeout(timer)
        reject(error)
      },
    )
  })
}

type AgendaSyncEntity = Patient | Appointment | ScheduleColumn | ScheduleBlock

function toSyncPayload(entity: AgendaSyncEntity): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(entity)) {
    if (LOCAL_ONLY_KEYS.has(key) || HEAVY_BINARY_KEYS.has(key)) continue
    payload[key] = value
  }
  return stripHeavyBinaryFields(payload) as Record<string, unknown>
}

function toSyncRecord(
  entity: AgendaSyncEntity,
  clinicId: string,
): ClinicalSyncRecord | null {
  const syncId = String(entity.syncId || ('id' in entity ? entity.id : '') || '').trim()
  const recordClinicId = clinicId
  if (!syncId || !recordClinicId) return null
  return {
    syncId,
    clinicId: recordClinicId,
    updatedAt: entity.updatedAt,
    deletedAt: 'deletedAt' in entity ? entity.deletedAt || null : null,
    payload: toSyncPayload({ ...entity, syncId }),
  }
}

function applyPayload<T extends AgendaSyncEntity>(
  remote: ClinicalSyncRecord,
  extras: Partial<T> = {},
): T {
  const payload = { ...remote.payload }
  delete payload.id
  delete payload.pendingSync
  delete payload.lastSyncedAt
  // Flags de listado viven en record.payload; se copian explícitamente al row Dexie.
  const clinicalFlags =
    'valuationOnly' in payload || 'phase' in payload || 'treatmentCompleted' in payload
      ? {
          valuationOnly: payload.valuationOnly as Patient['valuationOnly'],
          phase: payload.phase as Patient['phase'],
          treatmentCompleted: payload.treatmentCompleted as Patient['treatmentCompleted'],
        }
      : {}
  const sessionClinicId = getCurrentClinicId()
  // Sellar canónico de sesión al aplicar pull (evita purge por UUID/email legacy).
  const clinicId = sessionClinicId || String(remote.clinicId || '').trim()
  return {
    ...(payload as unknown as T),
    ...clinicalFlags,
    syncId: remote.syncId,
    clinicId,
    updatedAt: remote.updatedAt,
    pendingSync: false,
    lastSyncedAt: new Date().toISOString(),
    ...extras,
  }
}

async function findLocalPatient(remote: ClinicalSyncRecord): Promise<Patient | undefined> {
  const { rowBelongsToClinicScope } = await import('@/services/clinicLocalIsolation')
  const sessionClinicId = getCurrentClinicId()
  const remoteClinicId = String(remote.clinicId || sessionClinicId || '').trim()

  const originNeedle = String(remote.payload.kioskOriginId || '').trim()
  const bySync =
    (await db.patients.where('syncId').equals(remote.syncId).first()) ||
    (originNeedle ? await db.patients.where('syncId').equals(originNeedle).first() : undefined) ||
    (originNeedle
      ? await db.patients.filter((row) => String(row.kioskOriginId || '') === originNeedle).first()
      : undefined)
  if (bySync) {
    // Mismo syncId en el cubo de sesión (canónico o alias UUID/email).
    if (
      !bySync.clinicId ||
      rowBelongsToClinicScope(bySync.clinicId, sessionClinicId || remoteClinicId)
    ) {
      return bySync
    }
  }

  const documentNumber = String(remote.payload.documentNumber ?? '').trim()
  if (!documentNumber) return undefined

  // Merge solo si el documento pertenece al cubo de la sesión (aliases incluidos).
  const candidates = await db.patients.where('documentNumber').equals(documentNumber).toArray()
  const scopeId = sessionClinicId || remoteClinicId
  if (!scopeId) return candidates[0]
  return candidates.find((patient) => rowBelongsToClinicScope(patient.clinicId, scopeId))
}

async function findLocalAppointment(remote: ClinicalSyncRecord): Promise<Appointment | undefined> {
  return db.appointments.where('syncId').equals(remote.syncId).first()
}

async function resolveLocalPatientId(remote: ClinicalSyncRecord): Promise<string | undefined> {
  const patientSyncId = String(remote.payload.patientSyncId ?? '').trim()
  if (patientSyncId) {
    const patient = await db.patients.where('syncId').equals(patientSyncId).first()
    if (patient?.id != null) return String(patient.id)
  }
  const fallback = remote.payload.patientId
  return fallback == null || fallback === '' ? undefined : String(fallback)
}

import {
  isLegacyEntityAck,
  mergeShouldSkipLocal,
  localTombstoneBlocksRemote,
  preferLocalChairNameOnStampTie,
  shouldApplyRemoteAgendaUpdate,
} from '@/utils/agendaMergeRules'

export {
  mergeShouldSkipLocal,
  localTombstoneBlocksRemote,
  shouldApplyRemoteAgendaUpdate,
}

async function mergePatients(records: ClinicalSyncRecord[]): Promise<boolean> {
  let changed = false
  for (const remote of records) {
    const local = await findLocalPatient(remote)
    if (mergeShouldSkipLocal(local)) {
      if (local && local.syncId !== remote.syncId && local.id != null) {
        const linked = linkPatientSyncIdentity(local.syncId, remote.syncId, local.kioskOriginId)
        await db.patients.update(local.id, {
          syncId: linked.syncId,
          ...(linked.kioskOriginId ? { kioskOriginId: linked.kioskOriginId } : {}),
        })
        changed = true
      }
      continue
    }
    if (local) {
      if (stampOf(remote) <= stampOf(local)) continue
      if (local.id == null) continue
      let next = applyPayload<Patient>(remote)
      next = preserveOmittedLocalFields(
        local as unknown as Record<string, unknown>,
        next as unknown as Record<string, unknown>,
      ) as Patient
      delete next.id
      const apertura = conservarFechaApertura(local.createdAt, next.createdAt)
      if (apertura) next.createdAt = apertura
      else delete next.createdAt
      next.legacyNumericIds = mergeLegacyNumericIds(local, remote, next)
      const linked = linkPatientSyncIdentity(
        local.syncId,
        next.syncId || remote.syncId,
        local.kioskOriginId || next.kioskOriginId,
      )
      next.syncId = linked.syncId || next.syncId
      if (linked.kioskOriginId) next.kioskOriginId = linked.kioskOriginId
      await db.patients.update(local.id, next)
      changed = true
      continue
    }
    const next = applyPayload<Patient>(remote)
    delete next.id
    if (!conservarFechaApertura(next.createdAt)) {
      next.createdAt = new Date().toISOString()
    }
    next.legacyNumericIds = mergeLegacyNumericIds(undefined, remote, next)
    await db.patients.add(next)
    changed = true
  }
  return changed
}

function mergeLegacyNumericIds(
  local: Patient | undefined,
  remote: ClinicalSyncRecord,
  next: Patient,
): string[] {
  const ids = new Set<string>()
  for (const value of [
    ...(Array.isArray(local?.legacyNumericIds) ? local!.legacyNumericIds : []),
    ...(Array.isArray(next.legacyNumericIds) ? next.legacyNumericIds : []),
  ]) {
    if (value != null && /^\d+$/.test(String(value))) ids.add(String(value))
  }
  if (local?.id != null && /^\d+$/.test(String(local.id))) ids.add(String(local.id))
  const payload = remote.payload && typeof remote.payload === 'object' ? remote.payload : {}
  for (const key of ['id', 'localId', 'patientId'] as const) {
    const raw = payload[key]
    if (raw != null && /^\d+$/.test(String(raw))) ids.add(String(raw))
  }
  return [...ids]
}

function sealAgendaDelete<T extends { deletedAt?: string | null; explicitDelete?: boolean }>(
  raw: ClinicalSyncRecord,
  next: T,
): T {
  if (isExplicitAgendaDelete(raw)) {
    const deletedAt = String(raw.deletedAt || raw.payload?.deletedAt || '')
    next.deletedAt = deletedAt || null
    next.explicitDelete = true
    return next
  }
  next.deletedAt = null
  next.explicitDelete = false
  return next
}

async function mergeAppointments(records: ClinicalSyncRecord[]): Promise<boolean> {
  let changed = false
  for (const rawRemote of records) {
    const remote = deliverAgendaRecord(rawRemote) as ClinicalSyncRecord
    const local = await findLocalAppointment(remote)
    if (mergeShouldSkipLocal(local, remote)) {
      if (local && local.syncId !== remote.syncId && local.id != null) {
        await db.appointments.update(local.id, { syncId: remote.syncId })
        changed = true
      }
      continue
    }
    if (localTombstoneBlocksRemote(local, remote)) continue
    const patientId = await resolveLocalPatientId(remote)
    let next = applyPayload<Appointment>(remote, {
      patientId,
      deletedAt: remote.deletedAt || undefined,
    })
    delete next.id
    // applyPayload ya pone pendingSync:false; reforzar tras preserve (anti-repush).
    next.pendingSync = false
    if (local) {
      // Empate: remoto gana (server stamp(next) >= stamp(prev)).
      if (!remote.deletedAt && !shouldApplyRemoteAgendaUpdate(remote, local)) continue
      if (local.id == null) continue
      next = preserveOmittedLocalFields(
        local as unknown as Record<string, unknown>,
        next as unknown as Record<string, unknown>,
      ) as Appointment
      if (!next.columnId && local.columnId) next.columnId = local.columnId
      next.pendingSync = false
      sealAgendaDelete(rawRemote, next)
      await db.appointments.update(local.id, next)
      changed = true
      continue
    }
    sealAgendaDelete(rawRemote, next)
    if (next.deletedAt) {
      await db.appointments.add(next)
      changed = true
      continue
    }
    await db.appointments.add(next)
    changed = true
  }
  return changed
}

async function findLocalScheduleColumn(remote: ClinicalSyncRecord): Promise<ScheduleColumn | undefined> {
  const byId = await db.scheduleColumns.get(remote.syncId)
  if (byId) return byId
  return db.scheduleColumns.filter((row) => row.syncId === remote.syncId).first()
}

async function findLocalScheduleBlock(remote: ClinicalSyncRecord): Promise<ScheduleBlock | undefined> {
  return db.scheduleBlocks.filter((row) => row.syncId === remote.syncId).first()
}

async function mergeScheduleColumns(records: ClinicalSyncRecord[]): Promise<boolean> {
  let changed = false
  for (const rawRemote of records) {
    const remote = deliverAgendaRecord(rawRemote) as ClinicalSyncRecord
    const local = await findLocalScheduleColumn(remote)
    if (mergeShouldSkipLocal(local, remote)) continue
    if (localTombstoneBlocksRemote(local, remote)) continue
    let next = applyPayload<ScheduleColumn>(remote, {
      id: remote.syncId,
      deletedAt: remote.deletedAt || undefined,
    })
    next.id = remote.syncId
    next.syncId = remote.syncId
    next.pendingSync = false
    if (local) {
      if (!remote.deletedAt && !shouldApplyRemoteAgendaUpdate(remote, local)) {
        // Local más nuevo: reencolar rename si el servidor aún tiene «Silla 1».
        const localName = String(local.name || '').trim()
        const remoteName = agendaEntityDisplayName(remote)
        if (localName && remoteName && localName !== remoteName && local.pendingSync !== true) {
          await db.scheduleColumns.update(local.id, { pendingSync: true })
          changed = true
        }
        continue
      }
      next = preserveOmittedLocalFields(
        local as unknown as Record<string, unknown>,
        next as unknown as Record<string, unknown>,
      ) as ScheduleColumn
      // Nombre del usuario > fábrica remota («Silla 1»), aunque el stamp remoto sea más nuevo.
      next = preferLocalChairNameOnStampTie(local, next)
      const remoteName = agendaEntityDisplayName(remote)
      const namePreserved =
        String(local.name || '').trim() !== '' &&
        String(next.name || '').trim() === String(local.name || '').trim() &&
        String(next.name || '').trim() !== remoteName
      next.pendingSync = namePreserved ? true : false
      if (namePreserved) {
        next.updatedAt = local.updatedAt || next.updatedAt
      }
      sealAgendaDelete(rawRemote, next)
      await db.scheduleColumns.put(next)
      changed = true
      continue
    }
    sealAgendaDelete(rawRemote, next)
    await db.scheduleColumns.put(next)
    changed = true
  }
  return changed
}

async function mergeScheduleBlocks(records: ClinicalSyncRecord[]): Promise<boolean> {
  let changed = false
  for (const rawRemote of records) {
    const remote = deliverAgendaRecord(rawRemote) as ClinicalSyncRecord
    const local = await findLocalScheduleBlock(remote)
    if (mergeShouldSkipLocal(local, remote)) continue
    if (localTombstoneBlocksRemote(local, remote)) continue
    let next = applyPayload<ScheduleBlock>(remote, {
      deletedAt: remote.deletedAt || undefined,
    })
    next.syncId = remote.syncId
    next.pendingSync = false
    delete (next as { id?: unknown }).id
    if (local) {
      if (!remote.deletedAt && !shouldApplyRemoteAgendaUpdate(remote, local)) continue
      if (local.id == null) continue
      next = preserveOmittedLocalFields(
        local as unknown as Record<string, unknown>,
        next as unknown as Record<string, unknown>,
      ) as ScheduleBlock
      next.pendingSync = false
      sealAgendaDelete(rawRemote, next)
      await db.scheduleBlocks.update(local.id, next)
      changed = true
      continue
    }
    sealAgendaDelete(rawRemote, next)
    if (next.deletedAt) {
      await db.scheduleBlocks.add(next)
      changed = true
      continue
    }
    await db.scheduleBlocks.add(next)
    changed = true
  }
  return changed
}

async function withPatientSyncId(row: Appointment): Promise<Appointment> {
  if (row.patientSyncId || !row.patientId) return row
  const patient =
    (await db.patients.get(row.patientId)) ||
    (/^\d+$/.test(String(row.patientId))
      ? await db.patients.get(Number(row.patientId))
      : undefined)
  if (!patient?.syncId) return row
  return { ...row, patientSyncId: patient.syncId }
}

/**
 * Completa syncId solo en registros YA de esta clínica.
 * NUNCA reasigna clinicId ajeno (fuga multi-tenant / Superadmin → clínica nueva).
 */
async function adoptLocalRecords(clinicId: string): Promise<void> {
  const { clinicIdsMatch, rowBelongsToClinicScope, normalizeClinicKey } = await import(
    '@/services/clinicLocalIsolation'
  )
  const canonical = normalizeClinicKey(clinicId)
  await withRemotePullLock(async () => {
    const patients = await db.patients.toArray()
    for (const row of patients) {
      if (row.id == null) continue
      // Conservar aliases del mismo cubo; solo saltar clínicas ajenas.
      if (row.clinicId && !rowBelongsToClinicScope(row.clinicId, clinicId)) continue
      const patch: Partial<Patient> = {}
      if (!row.syncId) {
        const assigned = assignPatientSyncId(row.syncId, row.kioskOriginId)
        patch.syncId = assigned.syncId
        if (assigned.kioskOriginId) patch.kioskOriginId = assigned.kioskOriginId
      }
      if (!row.clinicId || (canonical && !clinicIdsMatch(row.clinicId, canonical))) {
        patch.clinicId = canonical || clinicId
      }
      if (Object.keys(patch).length > 0) await db.patients.update(row.id, patch)
    }
    const appointments = await db.appointments.toArray()
    for (const row of appointments) {
      if (row.id == null) continue
      if (row.clinicId && !rowBelongsToClinicScope(row.clinicId, clinicId)) continue
      const patch: Partial<Appointment> = {}
      if (!row.syncId) patch.syncId = generateId()
      if (!row.clinicId || (canonical && !clinicIdsMatch(row.clinicId, canonical))) {
        patch.clinicId = canonical || clinicId
      }
      if (Object.keys(patch).length > 0) await db.appointments.update(row.id, patch)
    }
  })
}

async function adoptAgendaRecords(clinicId: string): Promise<void> {
  const { rowBelongsToClinicScope, normalizeClinicKey } = await import(
    '@/services/clinicLocalIsolation'
  )
  const canonical = normalizeClinicKey(clinicId) || clinicId
  await withRemotePullLock(async () => {
    for (const row of await db.scheduleColumns.toArray()) {
      if (row.clinicId && !rowBelongsToClinicScope(row.clinicId, clinicId)) continue
      const patch: Partial<ScheduleColumn> = {}
      if (!row.syncId) patch.syncId = row.id
      if (!row.clinicId) patch.clinicId = canonical
      if (Object.keys(patch).length > 0) await db.scheduleColumns.update(row.id, patch)
    }
    for (const row of await db.scheduleBlocks.toArray()) {
      if (row.id == null) continue
      if (row.clinicId && !rowBelongsToClinicScope(row.clinicId, clinicId)) continue
      const patch: Partial<ScheduleBlock> = {}
      if (!row.syncId) patch.syncId = generateId()
      if (!row.clinicId) patch.clinicId = canonical
      if (Object.keys(patch).length > 0) await db.scheduleBlocks.update(row.id, patch)
    }
  })
}

async function pushAllLocal(
  clinicId: string,
  options?: { keepalive?: boolean; agendaOnly?: boolean },
): Promise<{
  ok: boolean
  acceptedPatients: number
  rejected: number
  acceptedSyncIds: string[]
  bodyBytes: number
}> {
  const { rowBelongsToClinicScope, ensureClinicLocalIsolation } = await import(
    '@/services/clinicLocalIsolation'
  )
  await ensureClinicLocalIsolation(clinicId)
  await adoptLocalRecords(clinicId)
  await adoptAgendaRecords(clinicId)

  const [patientsRaw, appointmentsRaw, columnsRaw, blocksRaw] = await Promise.all([
    options?.agendaOnly ? Promise.resolve([] as Patient[]) : db.patients.toArray(),
    db.appointments.toArray(),
    db.scheduleColumns.toArray(),
    db.scheduleBlocks.toArray(),
  ])
  const { filterAndQuarantineDecryptFailures } = await import('@/db/tolerantDexieEncryption')
  const patientsDecrypted = options?.agendaOnly
    ? patientsRaw
    : filterAndQuarantineDecryptFailures(db, 'patients', patientsRaw)
  const patients = patientsDecrypted.filter(
    (row) => !row.clinicId || rowBelongsToClinicScope(row.clinicId, clinicId),
  )
  const appointments = appointmentsRaw.filter(
    (row) => !row.clinicId || rowBelongsToClinicScope(row.clinicId, clinicId),
  )
  const columnsScoped = columnsRaw.filter(
    (row) => !row.clinicId || rowBelongsToClinicScope(row.clinicId, clinicId),
  )
  // Solo sillas dirty: evita ACK falso sobre snapshot viejo «Silla 1» tras un rename.
  const columns = columnsScoped.filter(
    (row) => row.pendingSync === true || !row.lastSyncedAt,
  )
  const blocksScoped = blocksRaw.filter(
    (row) => !row.clinicId || rowBelongsToClinicScope(row.clinicId, clinicId),
  )
  const blocks = blocksScoped.filter(
    (row) => row.pendingSync === true || !row.lastSyncedAt,
  )

  const patientRecords = patients
    .map((row) => toSyncRecord({ ...row, clinicId }, clinicId))
    .filter((row): row is ClinicalSyncRecord => row != null)

  const appointmentRecords = (
    await Promise.all(appointments.map((row) => withPatientSyncId({ ...row, clinicId })))
  )
    .map((row) => toSyncRecord(row, clinicId))
    .filter((row): row is ClinicalSyncRecord => row != null)

  const columnRecords = columns
    .map((row) => toSyncRecord({ ...row, syncId: row.syncId || row.id, clinicId }, clinicId))
    .filter((row): row is ClinicalSyncRecord => row != null)

  const blockRecords = blocks
    .map((row) => toSyncRecord({ ...row, clinicId }, clinicId))
    .filter((row): row is ClinicalSyncRecord => row != null)

  if (
    patientRecords.length === 0 &&
    appointmentRecords.length === 0 &&
    columnRecords.length === 0 &&
    blockRecords.length === 0
  ) {
    return { ok: true, acceptedPatients: 0, rejected: 0, acceptedSyncIds: [], bodyBytes: 0 }
  }

  const bodyObj = stripHeavyBinaryFields({
    patients: patientRecords,
    appointments: appointmentRecords,
    scheduleColumns: columnRecords,
    scheduleBlocks: blockRecords,
  })
  const bodyJson = JSON.stringify(bodyObj)
  const bodyBytes = bodyJson.length

  const { isKeepaliveSafePayload } = await import('@/utils/agendaEmergency')
  const useKeepalive = Boolean(options?.keepalive) && isKeepaliveSafePayload(bodyJson)

  const { response, payload } = await syncFetch('/api/sync/clinical', {
    method: 'POST',
    body: bodyJson,
    ...(useKeepalive ? { keepalive: true } : {}),
  })
  if (!response.ok) {
    return { ok: false, acceptedPatients: 0, rejected: 0, acceptedSyncIds: [], bodyBytes }
  }

  const acceptedPatientSyncIds = new Set(
    (Array.isArray(payload?.accepted?.patientSyncIds)
      ? payload.accepted.patientSyncIds
      : []
    ).map((id: unknown) => String(id)),
  )
  const acceptedAppointmentSyncIds = new Set(
    (Array.isArray(payload?.accepted?.appointmentSyncIds)
      ? payload.accepted.appointmentSyncIds
      : []
    ).map((id: unknown) => String(id)),
  )
  const acceptedColumnSyncIds = new Set(
    (Array.isArray(payload?.accepted?.scheduleColumnSyncIds)
      ? payload.accepted.scheduleColumnSyncIds
      : []
    ).map((id: unknown) => String(id)),
  )
  const acceptedBlockSyncIds = new Set(
    (Array.isArray(payload?.accepted?.scheduleBlockSyncIds)
      ? payload.accepted.scheduleBlockSyncIds
      : []
    ).map((id: unknown) => String(id)),
  )
  const acceptedPatients = Number(payload?.accepted?.patients) || 0
  const rejected = Number(payload?.accepted?.rejected) || 0
  const legacyPatients = isLegacyEntityAck({
    sent: patientRecords.length,
    acceptedCount: acceptedPatients,
    acceptedIdCount: acceptedPatientSyncIds.size,
    rejected,
  })
  const legacyAppointments = isLegacyEntityAck({
    sent: appointmentRecords.length,
    acceptedCount: Number(payload?.accepted?.appointments) || 0,
    acceptedIdCount: acceptedAppointmentSyncIds.size,
    rejected,
  })
  // Sillas: nunca ACK por conteo legado — exige scheduleColumnSyncIds con nombre reflejado.
  const legacyColumns = false
  const legacyBlocks = isLegacyEntityAck({
    sent: blockRecords.length,
    acceptedCount: Number(payload?.accepted?.scheduleBlocks) || 0,
    acceptedIdCount: acceptedBlockSyncIds.size,
    rejected,
  })

  const now = new Date().toISOString()
  const acceptedSyncIds: string[] = []
  await withRemotePullLock(async () => {
    for (const row of patients) {
      if (row.id == null) continue
      const syncId = String(row.syncId || '')
      if (!legacyPatients && (!syncId || !acceptedPatientSyncIds.has(syncId))) continue
      acceptedSyncIds.push(syncId)
      await db.patients.update(row.id, { pendingSync: false, lastSyncedAt: now, clinicId })
    }
    for (const row of appointments) {
      if (row.id == null) continue
      const syncId = String(row.syncId || '')
      if (!legacyAppointments && (!syncId || !acceptedAppointmentSyncIds.has(syncId))) continue
      acceptedSyncIds.push(syncId)
      await db.appointments.update(row.id, {
        pendingSync: false,
        lastSyncedAt: now,
        clinicId,
      })
    }
    for (const row of columns) {
      const syncId = String(row.syncId || row.id || '')
      if (!legacyColumns && (!syncId || !acceptedColumnSyncIds.has(syncId))) continue
      // Si hubo otro rename desde el snapshot del push, no borrar pendingSync.
      const current = await db.scheduleColumns.get(row.id)
      if (
        current &&
        agendaEntityDisplayName(current) !== agendaEntityDisplayName(row) &&
        agendaEntityDisplayName(current) !== ''
      ) {
        await db.scheduleColumns.update(row.id, {
          pendingSync: true,
          clinicId,
          syncId: current.syncId || syncId,
        })
        continue
      }
      acceptedSyncIds.push(syncId)
      await db.scheduleColumns.update(row.id, {
        pendingSync: false,
        lastSyncedAt: now,
        clinicId,
        syncId,
      })
    }
    for (const row of blocks) {
      if (row.id == null) continue
      const syncId = String(row.syncId || '')
      if (!legacyBlocks && (!syncId || !acceptedBlockSyncIds.has(syncId))) continue
      acceptedSyncIds.push(syncId)
      await db.scheduleBlocks.update(row.id, {
        pendingSync: false,
        lastSyncedAt: now,
        clinicId,
      })
    }
  })
  return { ok: true, acceptedPatients, rejected, acceptedSyncIds, bodyBytes }
}

/** Aplica pacientes, citas, sillas/bloqueos, historias y blobs del snapshot a IndexedDB. */
export async function applyFullClinicPull(
  payload: {
    patients?: ClinicalSyncRecord[]
    appointments?: ClinicalSyncRecord[]
    scheduleColumns?: ClinicalSyncRecord[]
    scheduleBlocks?: ClinicalSyncRecord[]
    clinicalRecords?: unknown
    odontograms?: unknown
    diagnosticAids?: unknown
    attachments?: unknown
    drafts?: unknown
    sync_queue?: unknown
  },
  options?: { hydrateBlobs?: boolean },
): Promise<boolean> {
  const patients = Array.isArray(payload.patients) ? payload.patients : []
  const appointments = Array.isArray(payload.appointments) ? payload.appointments : []
  const scheduleColumns = Array.isArray(payload.scheduleColumns) ? payload.scheduleColumns : []
  const scheduleBlocks = Array.isArray(payload.scheduleBlocks) ? payload.scheduleBlocks : []
  await withRemotePullLock(async () => {
    await mergePatients(patients)
    await mergeAppointments(appointments)
    await mergeScheduleColumns(scheduleColumns)
    await mergeScheduleBlocks(scheduleBlocks)
  })
  const extraChanged = await applyClinicSnapshot(payload as import('@/types/clinicalSync').ClinicalSyncPullResponse, {
    hydrateBlobs: options?.hydrateBlobs !== false,
  })
  // Si falta una silla referenciada por citas, recrearla con el mismo id (no mutar citas).
  try {
    const { healOrphanAgendaColumnIds } = await import('@/utils/healAgendaColumns')
    await healOrphanAgendaColumnIds()
  } catch (error) {
    console.warn('[Sync] healOrphanAgendaColumnIds falló:', error)
  }
  try {
    const { applyRememberedChairNames } = await import('@/utils/chairNamePreferences')
    await applyRememberedChairNames()
  } catch (error) {
    console.warn('[Sync] applyRememberedChairNames falló:', error)
  }
  try {
    await restoreAgendaEmergencyAfterPull({
      appointments,
      scheduleColumns,
      scheduleBlocks,
    })
  } catch (error) {
    console.warn('[Sync] restoreAgendaEmergencyAfterPull falló:', error)
  }
  await syncCitasToLocalStorage()
  renderCitas()
  return (
    extraChanged ||
    patients.length > 0 ||
    appointments.length > 0 ||
    scheduleColumns.length > 0 ||
    scheduleBlocks.length > 0
  )
}

export type PushAgendaNowResult = {
  ok: boolean
  timedOut?: boolean
  usedKeepalive?: boolean
  wroteEmergency?: boolean
  acceptedSyncIds: string[]
  error?: string
}

/** Estima bytes del POST agenda-only (para decidir emergency-before-push). */
async function estimateAgendaPushBodyBytes(clinicId: string): Promise<number> {
  const { rowBelongsToClinicScope } = await import('@/services/clinicLocalIsolation')
  await adoptAgendaRecords(clinicId)
  const [appointments, columns, blocks] = await Promise.all([
    db.appointments.toArray(),
    db.scheduleColumns.toArray(),
    db.scheduleBlocks.toArray(),
  ])
  const appointmentRecords = (
    await Promise.all(
      appointments
        .filter((row) => !row.clinicId || rowBelongsToClinicScope(row.clinicId, clinicId))
        .map((row) => withPatientSyncId({ ...row, clinicId })),
    )
  )
    .map((row) => toSyncRecord(row, clinicId))
    .filter((row): row is ClinicalSyncRecord => row != null)
  const columnRecords = columns
    .filter((row) => !row.clinicId || rowBelongsToClinicScope(row.clinicId, clinicId))
    .map((row) => toSyncRecord({ ...row, syncId: row.syncId || row.id, clinicId }, clinicId))
    .filter((row): row is ClinicalSyncRecord => row != null)
  const blockRecords = blocks
    .filter((row) => !row.clinicId || rowBelongsToClinicScope(row.clinicId, clinicId))
    .map((row) => toSyncRecord({ ...row, clinicId }, clinicId))
    .filter((row): row is ClinicalSyncRecord => row != null)
  const bodyJson = JSON.stringify(
    stripHeavyBinaryFields({
      patients: [],
      appointments: appointmentRecords,
      scheduleColumns: columnRecords,
      scheduleBlocks: blockRecords,
    }),
  )
  const { utf8ByteLength } = await import('@/utils/agendaEmergency')
  return utf8ByteLength(bodyJson)
}

/**
 * Push inmediato de agenda (citas + sillas + bloqueos).
 * Si writeEmergencyOnFailure: persiste mhd_agenda_emergency ANTES del push cuando
 * el payload supera ~48 KiB (keepalive no fiable) o no hay red; también tras
 * fallo/timeout — siempre antes de que el caller haga purge.
 */
export async function pushAgendaNow(options?: {
  keepalive?: boolean
  timeoutMs?: number
  writeEmergencyOnFailure?: boolean
}): Promise<PushAgendaNowResult> {
  const clinicId = getCurrentClinicId()
  if (!clinicId) {
    return { ok: false, acceptedSyncIds: [], error: 'Sin clinicId de sesión' }
  }
  const timeoutMs = options?.timeoutMs ?? CLINICAL_SYNC_FETCH_TIMEOUT_MS
  const wantEmergency = options?.writeEmergencyOnFailure !== false
  let wroteEmergency = false

  const persistEmergencyFirst = async (reason: string) => {
    if (!wantEmergency) return
    console.warn('[agenda] Persistiendo mhd_agenda_emergency:', reason)
    await writePendingAgendaEmergency(clinicId)
    wroteEmergency = true
  }

  try {
    const offline =
      typeof navigator !== 'undefined' && navigator.onLine === false
    if (offline) {
      await persistEmergencyFirst('offline-before-push')
    } else if (wantEmergency) {
      const bytes = await estimateAgendaPushBodyBytes(clinicId)
      const { AGENDA_KEEPALIVE_MAX_BYTES } = await import('@/utils/agendaEmergency')
      if (bytes > AGENDA_KEEPALIVE_MAX_BYTES) {
        await persistEmergencyFirst(`payload-${bytes}b-exceeds-keepalive`)
      }
    }

    const raced = await Promise.race([
      pushAllLocal(clinicId, { keepalive: options?.keepalive, agendaOnly: true }).then((result) => ({
        timedOut: false as const,
        result,
      })),
      new Promise<{ timedOut: true }>((resolve) => {
        window.setTimeout(() => resolve({ timedOut: true }), timeoutMs)
      }),
    ])
    if (raced.timedOut) {
      await persistEmergencyFirst('push-timeout')
      return {
        ok: false,
        timedOut: true,
        wroteEmergency,
        acceptedSyncIds: [],
        error: 'Timeout al subir la agenda',
      }
    }
    if (!raced.result.ok) {
      await persistEmergencyFirst('push-rejected')
      return {
        ok: false,
        wroteEmergency,
        acceptedSyncIds: [],
        error: 'El servidor rechazó el push de agenda',
      }
    }
    const { pruneAgendaEmergency } = await import('@/utils/agendaEmergency')
    pruneAgendaEmergency(raced.result.acceptedSyncIds)
    return {
      ok: true,
      usedKeepalive: Boolean(options?.keepalive) && raced.result.bodyBytes <= 48 * 1024,
      wroteEmergency,
      acceptedSyncIds: raced.result.acceptedSyncIds,
    }
  } catch (error) {
    await persistEmergencyFirst('push-exception').catch(() => undefined)
    return {
      ok: false,
      wroteEmergency,
      acceptedSyncIds: [],
      error: error instanceof Error ? error.message : 'No se pudo subir la agenda',
    }
  }
}

/** Público: snapshot de emergencia de filas pending (logout/purge/tests). */
export async function ensureAgendaEmergencySnapshot(clinicId?: string): Promise<boolean> {
  const id = clinicId || getCurrentClinicId()
  if (!id) return false
  await writePendingAgendaEmergency(id)
  const { readAgendaEmergency } = await import('@/utils/agendaEmergency')
  return Boolean(readAgendaEmergency()?.rows?.length)
}

async function writePendingAgendaEmergency(clinicId: string): Promise<void> {
  const {
    writeAgendaEmergency,
    emergencyRowFromSyncRecord,
  } = await import('@/utils/agendaEmergency')
  const { rowBelongsToClinicScope } = await import('@/services/clinicLocalIsolation')
  await adoptAgendaRecords(clinicId)
  const [appointments, columns, blocks] = await Promise.all([
    db.appointments.toArray(),
    db.scheduleColumns.toArray(),
    db.scheduleBlocks.toArray(),
  ])
  const rows = [
    ...appointments
      .filter(
        (row) =>
          (row.pendingSync === true || !row.lastSyncedAt) &&
          (!row.clinicId || rowBelongsToClinicScope(row.clinicId, clinicId)),
      )
      .map((row) => {
        const record = toSyncRecord({ ...row, clinicId }, clinicId)
        return record ? emergencyRowFromSyncRecord('appointment', record) : null
      }),
    ...columns
      .filter(
        (row) =>
          (row.pendingSync === true || !row.lastSyncedAt) &&
          (!row.clinicId || rowBelongsToClinicScope(row.clinicId, clinicId)),
      )
      .map((row) => {
        const record = toSyncRecord(
          { ...row, syncId: row.syncId || row.id, clinicId },
          clinicId,
        )
        return record ? emergencyRowFromSyncRecord('scheduleColumn', record) : null
      }),
    ...blocks
      .filter(
        (row) =>
          (row.pendingSync === true || !row.lastSyncedAt) &&
          (!row.clinicId || rowBelongsToClinicScope(row.clinicId, clinicId)),
      )
      .map((row) => {
        const record = toSyncRecord({ ...row, clinicId }, clinicId)
        return record ? emergencyRowFromSyncRecord('scheduleBlock', record) : null
      }),
  ].filter((row): row is NonNullable<typeof row> => row != null)

  if (rows.length === 0) return
  writeAgendaEmergency({
    timestamp: new Date().toISOString(),
    clinicId,
    rows,
  })
}

/** Restaura emergency stamp-aware tras pull; borra syncIds confirmados. */
export async function restoreAgendaEmergencyAfterPull(remoteMaps: {
  appointments?: ClinicalSyncRecord[]
  scheduleColumns?: ClinicalSyncRecord[]
  scheduleBlocks?: ClinicalSyncRecord[]
}): Promise<number> {
  const {
    readAgendaEmergency,
    shouldApplyEmergencyRow,
    syncRecordFromEmergencyRow,
    pruneAgendaEmergency,
  } = await import('@/utils/agendaEmergency')
  const snap = readAgendaEmergency()
  if (!snap) return 0
  const clinicId = getCurrentClinicId() || snap.clinicId
  if (!clinicId || snap.clinicId !== clinicId) return 0

  const remoteByEntity = {
    appointment: new Map((remoteMaps.appointments || []).map((r) => [r.syncId, r])),
    scheduleColumn: new Map((remoteMaps.scheduleColumns || []).map((r) => [r.syncId, r])),
    scheduleBlock: new Map((remoteMaps.scheduleBlocks || []).map((r) => [r.syncId, r])),
  }

  const appts: ClinicalSyncRecord[] = []
  const cols: ClinicalSyncRecord[] = []
  const blks: ClinicalSyncRecord[] = []
  const confirmed: string[] = []

  for (const row of snap.rows) {
    const remote = remoteByEntity[row.entity].get(row.syncId) || null
    let local:
      | { updatedAt?: string; deletedAt?: string; serverUpdatedAt?: string }
      | null
      | undefined = null
    if (row.entity === 'appointment') {
      local = (await db.appointments.where('syncId').equals(row.syncId).first()) || null
    } else if (row.entity === 'scheduleColumn') {
      local = (await db.scheduleColumns.get(row.syncId)) || null
    } else {
      local = (await db.scheduleBlocks.filter((b) => b.syncId === row.syncId).first()) || null
    }

    const remoteStamp = remote
      ? {
          updatedAt: remote.updatedAt,
          deletedAt: remote.deletedAt,
          serverUpdatedAt: (remote as { serverUpdatedAt?: string }).serverUpdatedAt,
        }
      : null

    if (remote && stampOf(remote) >= stampOf(row)) {
      if (row.entity === 'scheduleColumn') {
        const remoteName = agendaEntityDisplayName(remote)
        const emergencyName = agendaEntityDisplayName(row)
        if (remoteName && emergencyName && remoteName !== emergencyName) {
          // Stamp remoto gana pero el nombre no coincide: no confirmar; reintentar restore/push.
          continue
        }
      }
      confirmed.push(row.syncId)
      continue
    }
    if (!shouldApplyEmergencyRow(row, local, remoteStamp)) {
      continue
    }

    const record = syncRecordFromEmergencyRow(row, clinicId)
    if (row.entity === 'appointment') appts.push(record)
    else if (row.entity === 'scheduleColumn') cols.push(record)
    else blks.push(record)
  }

  if (appts.length || cols.length || blks.length) {
    await withRemotePullLock(async () => {
      if (appts.length) await mergeAppointments(appts)
      if (cols.length) await mergeScheduleColumns(cols)
      if (blks.length) await mergeScheduleBlocks(blks)
    })
    const pushed = await pushAllLocal(clinicId, { agendaOnly: true }).catch(() => null)
    if (pushed?.ok) pruneAgendaEmergency([...pushed.acceptedSyncIds, ...confirmed])
    else if (confirmed.length) pruneAgendaEmergency(confirmed)
    return appts.length + cols.length + blks.length
  }

  if (confirmed.length > 0) pruneAgendaEmergency(confirmed)
  return 0
}

/**
 * Pull full=0. Incluye pacientes, citas y metadatos livianos de exámenes
 * (sin base64). Sirve para rehidratar la sección 5 cuando IndexedDB está vacío.
 */
export async function pullSlimClinicMetadata(): Promise<boolean> {
  const result = await pullAndMerge(false)
  return result.ok
}

async function pullAndMerge(
  includeBlobs = false,
  options?: { timeoutMs?: number },
): Promise<{ ok: boolean; patients: number; error?: string; code?: string }> {
  const { response, payload } = await syncFetch(
    `/api/sync/pull?full=${includeBlobs ? '1' : '0'}`,
    options?.timeoutMs ? { timeoutMs: options.timeoutMs } : undefined,
  )
  if (!response.ok) {
    return {
      ok: false,
      patients: 0,
      error: String(payload?.error || `HTTP ${response.status}`),
      code: payload?.code ? String(payload.code) : undefined,
    }
  }
  await applyFullClinicPull(payload, { hydrateBlobs: includeBlobs })
  const patients = Array.isArray(payload.patients)
    ? payload.patients.length
    : Number(payload.patientCount) || 0
  return { ok: true, patients }
}

/**
 * El pull global ya no incluye drafts (OOM). Al abrir un paciente valorado
 * pedimos solo su borrador y lo fusionamos en IndexedDB.
 */
export async function pullPatientDraftOnDemand(patientSyncId: string): Promise<boolean> {
  const syncId = String(patientSyncId || '').trim()
  if (!syncId) return false
  const auth = getStoredApiAuth()
  if (!auth?.token) return false
  const { response, payload } = await syncFetch(
    `/api/sync/draft/${encodeURIComponent(syncId)}`,
    { timeoutMs: 45_000 },
  )
  if (!response.ok || !payload?.draft) {
    console.warn('[Sync] pullPatientDraftOnDemand failed', {
      syncId,
      status: response.status,
      error: payload?.error,
      code: payload?.code,
    })
    return false
  }
  await applyClinicSnapshot(
    {
      clinicId: String(payload.clinicId || auth.clinicId || ''),
      drafts: [payload.draft],
    } as import('@/types/clinicalSync').ClinicalSyncPullResponse,
    { hydrateBlobs: false },
  )
  return true
}

/**
 * Al abrir una ficha: baja borrador íntegro, historias firmadas y exámenes de ese paciente.
 * Envía UUID, id local y cédula: el servidor no depende del número de la URL.
 */
export async function pullPatientChartOnDemand(
  patientSyncId: string,
  lookup?: {
    localId?: string | number | null
    documentNumber?: string | null
    kioskOriginId?: string | null
  },
): Promise<boolean> {
  const syncId = String(patientSyncId || '').trim()
  const localId = String(lookup?.localId ?? '').trim()
  const documentNumber = String(lookup?.documentNumber ?? '').trim()
  const kioskOriginId = String(lookup?.kioskOriginId ?? '').trim()
  const routeKey = syncId || localId || documentNumber
  if (!routeKey) return false
  const auth = getStoredApiAuth()
  if (!auth?.token) return false
  const params = new URLSearchParams()
  if (syncId) params.set('patientSyncId', syncId)
  if (localId) params.set('localId', localId)
  if (documentNumber) params.set('documentNumber', documentNumber)
  if (kioskOriginId) params.set('kioskOriginId', kioskOriginId)
  const query = params.toString()
  const { response, payload } = await syncFetch(
    `/api/patients/${encodeURIComponent(routeKey)}/chart${query ? `?${query}` : ''}`,
    { timeoutMs: 45_000 },
  )
  if (!response.ok) {
    console.warn('[Sync] pullPatientChartOnDemand failed', {
      syncId,
      localId,
      status: response.status,
      error: payload?.error,
      code: payload?.code,
    })
    return false
  }
  const draft = payload?.draft
  await applyClinicSnapshot(
    {
      clinicId: String(payload.clinicId || auth.clinicId || ''),
      clinicalRecords: Array.isArray(payload.clinicalRecords) ? payload.clinicalRecords : [],
      odontograms: Array.isArray(payload.odontograms) ? payload.odontograms : [],
      diagnosticAids: Array.isArray(payload.diagnosticAids) ? payload.diagnosticAids : [],
      drafts: draft ? [draft] : [],
    } as import('@/types/clinicalSync').ClinicalSyncPullResponse,
    { hydrateBlobs: false },
  )

  // Asegura fila en Dexie: el chart puede existir en RDS aunque el listado local
  // aún no haya rehidratado el paciente (o el id de la URL sea un localId legacy).
  const resolvedSyncId = String(
    payload?.patientSyncId || syncId || draft?.syncId || draft?.payload?.patientSyncId || '',
  ).trim()
  const resolvedDoc = String(
    payload?.documentNumber || documentNumber || draft?.payload?.documentNumber || '',
  ).trim()
  const resolvedLocalId = String(payload?.localId || localId || '').trim()
  if (resolvedSyncId || resolvedDoc) {
    await ensureLocalPatientFromChartIdentity({
      syncId: resolvedSyncId,
      documentNumber: resolvedDoc,
      localId: resolvedLocalId,
      clinicId: String(payload.clinicId || auth.clinicId || getCurrentClinicId() || ''),
      draftPayload: draft?.payload && typeof draft.payload === 'object' ? draft.payload : null,
    })
  }
  return true
}

async function ensureLocalPatientFromChartIdentity(input: {
  syncId: string
  documentNumber: string
  localId: string
  clinicId: string
  draftPayload: Record<string, unknown> | null
}): Promise<void> {
  const syncId = String(input.syncId || '').trim()
  const documentNumber = String(input.documentNumber || '').trim()
  const localId = String(input.localId || '').trim()
  const clinicId = String(input.clinicId || '').trim()
  const payload = input.draftPayload || {}

  const origin = String(
    payload.kioskOriginId || (isKioskOriginId(syncId) ? syncId : ''),
  ).trim()
  let existing =
    (syncId ? await db.patients.where('syncId').equals(syncId).first() : undefined) ||
    (origin && origin !== syncId
      ? await db.patients.where('syncId').equals(origin).first()
      : undefined) ||
    (documentNumber
      ? await db.patients.where('documentNumber').equals(documentNumber).first()
      : undefined)

  const legacyNumericIds = new Set<string>(
    Array.isArray(existing?.legacyNumericIds)
      ? existing!.legacyNumericIds!.map(String)
      : [],
  )
  if (localId && /^\d+$/.test(localId)) legacyNumericIds.add(localId)
  if (existing?.id != null && /^\d+$/.test(String(existing.id))) {
    legacyNumericIds.add(String(existing.id))
  }

  if (existing?.id != null) {
    const linked = linkPatientSyncIdentity(existing.syncId, syncId, existing.kioskOriginId || origin)
    await db.patients.update(existing.id, {
      ...(linked.syncId ? { syncId: linked.syncId } : {}),
      ...(linked.kioskOriginId ? { kioskOriginId: linked.kioskOriginId } : {}),
      ...(clinicId && !existing.clinicId ? { clinicId } : {}),
      legacyNumericIds: [...legacyNumericIds],
      pendingSync: false,
      lastSyncedAt: new Date().toISOString(),
    })
    return
  }

  if (shouldRefuseKioskGhost(syncId, documentNumber)) return
  const birthDate = normalizeBirthDate(payload.birthDate)
  if (isKioskOriginId(syncId) && !birthDate) return

  const firstName = String(payload.firstName || payload.nombre || '').trim() || 'Paciente'
  const lastName = String(payload.lastName || payload.apellido || '').trim() || syncId.slice(0, 8) || 'Sincronizado'
  const now = new Date().toISOString()
  const linkedNew = linkPatientSyncIdentity('', syncId, origin)
  await db.patients.add({
    documentType: (String(payload.documentType || 'CC').trim() || 'CC') as Patient['documentType'],
    documentNumber: documentNumber || `SYNC-${syncId || localId || Date.now()}`,
    firstName,
    lastName,
    birthDate: birthDate || '2000-01-01',
    gender: (String(payload.gender || 'O') as Patient['gender']) || 'O',
    phone: String(payload.phone || ''),
    email: payload.email ? String(payload.email) : undefined,
    address: payload.address ? String(payload.address) : undefined,
    city: payload.city ? String(payload.city) : undefined,
    insurer: payload.insurer ? String(payload.insurer) : undefined,
    createdAt: String(payload.createdAt || now),
    updatedAt: String(payload.updatedAt || now),
    syncId: linkedNew.syncId || syncId || undefined,
    kioskOriginId: linkedNew.kioskOriginId,
    clinicId: clinicId || undefined,
    legacyNumericIds: [...legacyNumericIds],
    valuationOnly: payload.valuationOnly as Patient['valuationOnly'],
    treatmentCompleted: payload.treatmentCompleted as Patient['treatmentCompleted'],
    phase: payload.phase as Patient['phase'],
    pendingSync: false,
    lastSyncedAt: now,
  })
}

/**
 * Tras login/pull slim: rehidrata valuationDraft de valorados que aún no lo tienen
 * en Dexie. Evita ficha vacía la primera vez que se abre Pacientes Valorados.
 */
export async function prefetchMissingValuationDrafts(options?: {
  limit?: number
  concurrency?: number
}): Promise<number> {
  const limit = Math.max(1, options?.limit ?? 40)
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? 2, 3))
  const auth = getStoredApiAuth()
  if (!auth?.token) return 0

  const { isValuatedOnlyPatient } = await import('@/types/patient')
  const { getPatientClinicalDraft, pickLivingDraftForm } = await import(
    '@/utils/patientClinicalDraft'
  )
  const { clinicalFormHasContent } = await import('../../shared/clinicalRecordGuard.js')
  const { belongsToCurrentClinic } = await import('@/services/clinicLocalIsolation')
  const clinicId = getCurrentClinicId()

  const patients = await db.patients.toArray()
  const missing: string[] = []
  for (const patient of patients) {
    if (missing.length >= limit) break
    if (!isValuatedOnlyPatient(patient)) continue
    if (clinicId && !belongsToCurrentClinic(patient, clinicId)) continue
    const syncId = String(patient.syncId || '').trim()
    if (!syncId || patient.id == null) continue
    try {
      const draft = await getPatientClinicalDraft(String(patient.id))
      const living = pickLivingDraftForm(draft?.clinicalDraft, draft?.valuationDraft)
      if (clinicalFormHasContent(living)) continue
      missing.push(syncId)
    } catch {
      missing.push(syncId)
    }
  }

  let recovered = 0
  for (let i = 0; i < missing.length; i += concurrency) {
    const chunk = missing.slice(i, i + concurrency)
    const results = await Promise.all(
      chunk.map((syncId) => pullPatientDraftOnDemand(syncId).catch(() => false)),
    )
    recovered += results.filter(Boolean).length
  }
  if (recovered > 0) {
    console.info('[Sync] Prefetch valuationDraft recuperó', recovered, 'valorados')
  }
  return recovered
}

/**
 * Pull forzado al iniciar sesión.
 * Médico-legal: NUNCA vacía Dexie antes del pull; si el pull falla, conserva
 * los pacientes locales y no confirma la época de schema.
 */
export async function pullCompleteClinicOnLogin(): Promise<boolean> {
  const auth = getStoredApiAuth()
  if (!auth?.token) return false
  try {
    return await withTimeout(
      (async () => {
        const clinicId = getCurrentClinicId()
        const { markInitialClinicPullStarted, recordPullSuccess, recordPullFailure } = await import(
          '@/services/clinicalSyncHealth'
        )
        markInitialClinicPullStarted(clinicId || undefined)

        const { ensureDentalDatabaseForAuth } = await import('@/db/database')
        // Misma resolución canónica que AuthContext / purge (nunca UUID crudo del maestro).
        await ensureDentalDatabaseForAuth(auth.user?.id, clinicId)
        const {
          ensureClinicLocalIsolation,
          ensureSyncSchemaEpoch,
          commitSyncSchemaEpoch,
          clinicIdsMatch,
          rowBelongsToClinicScope,
        } = await import('@/services/clinicLocalIsolation')
        // Bump SYNC_SCHEMA_VERSION → invalida caché (conserva Dexie) → pull fresco.
        const { upgraded } = await ensureSyncSchemaEpoch()
        if (clinicId) {
          await ensureClinicLocalIsolation(clinicId)
        }

        if (!upgraded) {
          if (typeof window !== 'undefined' && typeof window.__doctorSEOForceClinicPull === 'function') {
            const forced = await window.__doctorSEOForceClinicPull(auth.token, auth.user)
            if (forced) {
              const cached = await readCachedClinicPull()
              if (
                cached &&
                clinicId &&
                cached.clinicId &&
                clinicIdsMatch(cached.clinicId, clinicId)
              ) {
                await applyFullClinicPull(cached)
              }
              commitSyncSchemaEpoch()
              if (clinicId) {
                const cachedCount = Array.isArray(cached?.patients) ? cached.patients.length : 0
                recordPullSuccess(clinicId, cachedCount)
              }
              return true
            }
          }
          const cached = await readCachedClinicPull()
          if (cached && clinicId && cached.clinicId && clinicIdsMatch(cached.clinicId, clinicId)) {
            await applyFullClinicPull(cached)
          }
        }
        if (!clinicId) {
          recordPullFailure('', 'Sin clinicId de sesión')
          return false
        }

        // Primero metadata (rápido); luego blobs si hay red.
        let merged = await pullAndMerge(false, {
          timeoutMs: CLINICAL_SYNC_LOGIN_FETCH_TIMEOUT_MS,
        })
        if (merged.ok && merged.patients > 0) {
          commitSyncSchemaEpoch()
          recordPullSuccess(clinicId, merged.patients)
          // Historias/odontogramas en segundo plano (sin drafts pesados).
          void pullAndMerge(true, { timeoutMs: CLINICAL_SYNC_LOGIN_FETCH_TIMEOUT_MS }).catch(
            () => undefined,
          )
        } else if (merged.ok) {
          // Pull OK pero 0 pacientes: intentar full por si el compacto falló.
          merged = await pullAndMerge(true, {
            timeoutMs: CLINICAL_SYNC_LOGIN_FETCH_TIMEOUT_MS,
          })
          if (merged.ok) {
            commitSyncSchemaEpoch()
            recordPullSuccess(clinicId, merged.patients)
          }
        }

        await syncCitasToLocalStorage()
        renderCitas()

        if (merged.ok) {
          if (merged.patients === 0) recordPullSuccess(clinicId, 0)
          // Segundo plano: drafts de valoración (el pull slim no los trae).
          void prefetchMissingValuationDrafts().catch(() => undefined)
          return true
        }

        // Pull falló: conservar datos locales si existen (offline / 502).
        const localCount = await db.patients
          .filter((row) => rowBelongsToClinicScope(row.clinicId, clinicId))
          .count()
        recordPullFailure(clinicId, merged.error, merged.code)
        if (localCount > 0) {
          console.warn(
            '[Sync] Pull al login falló; se conservan pacientes locales (datos clínicos).',
            { localCount, clinicId },
          )
          void prefetchMissingValuationDrafts().catch(() => undefined)
          return true
        }
        return false
      })(),
      CLINICAL_SYNC_LOGIN_CYCLE_TIMEOUT_MS,
      'Pull clínico al login',
    )
  } catch (error) {
    // Timeout/red: no destruir datos locales.
    try {
      const clinicId = getCurrentClinicId()
      const { recordPullFailure } = await import('@/services/clinicalSyncHealth')
      recordPullFailure(
        clinicId,
        error instanceof Error ? error.message : 'Pull clínico falló',
      )
      const { rowBelongsToClinicScope } = await import('@/services/clinicLocalIsolation')
      const localCount = clinicId
        ? await db.patients.filter((row) => rowBelongsToClinicScope(row.clinicId, clinicId)).count()
        : await db.patients.count()
      if (localCount > 0) return true
    } catch {
      /* ignore */
    }
    return false
  }
}

if (typeof window !== 'undefined') {
  window.__doctorSEOApplyClinicPull = applyFullClinicPull
  window.dispatchEvent(new Event('doctorSEO-clinic-pull-applier-ready'))
}

let inFlight: Promise<boolean> | null = null
let queued = false

async function performClinicalSyncCycle(): Promise<boolean> {
  const auth = getStoredApiAuth()
  const clinicId = getCurrentClinicId()
  if (!auth?.token || !clinicId) return false

  const run = async () => {
    await flushPendingClinicalDraft().catch(() => undefined)
    // Secuencial: nunca /clinical y /push en paralelo (t3.micro).
    await pushAllLocal(clinicId).catch(() => false)
    await pushClinicSnapshotLocal(clinicId).catch(() => false)
    const changed = await pullAndMerge(false).catch(() => ({ ok: false, patients: 0 }))
    await syncCitasToLocalStorage()
    renderCitas()
    return changed.ok
  }

  try {
    return await withTimeout(run(), CLINICAL_SYNC_CYCLE_TIMEOUT_MS, 'Ciclo de sync clínico')
  } catch {
    return false
  }
}

/** Ciclo silencioso: un solo vuelo; coalesces ráfagas dirty tras Drive. */
export function runClinicalSyncCycle(): Promise<boolean> {
  if (isClinicalSyncPaused()) return Promise.resolve(false)
  if (inFlight) {
    queued = true
    return inFlight
  }
  const cycle = performClinicalSyncCycle()
  inFlight = cycle.finally(() => {
    // Siempre libera el lock, incluso tras timeout/abort.
    inFlight = null
    if (queued) {
      queued = false
      if (!isClinicalSyncPaused()) void runClinicalSyncCycle()
      else queued = false
    }
  })
  return inFlight
}

export function scheduleClinicalSync(delayMs = DIRTY_DEBOUNCE_MS): void {
  if (typeof window === 'undefined') return
  if (isClinicalSyncPaused()) return
  if (dirtyTimer) window.clearTimeout(dirtyTimer)
  dirtyTimer = window.setTimeout(() => {
    dirtyTimer = null
    void runClinicalSyncCycle()
  }, delayMs) as unknown as number
}

setClinicalSyncDirtyListener(() => {
  scheduleClinicalSync()
})

export type ForzarSincronizacionResult = {
  ok: boolean
  /** Pacientes que el servidor tiene de esta clínica después del pull. */
  patients: number
  /** Pacientes que el servidor aceptó en esta subida. */
  acceptedPatients: number
  /** Fichas de este equipo que siguen sin acuse. */
  pending: number
  localPatients: number
  appointments: number
  clinicId?: string
  error?: string
}

/** Sube IndexedDB completo a /api/sync/clinical y baja el snapshot. Usar desde UI o consola. */
export async function forzarSincronizacionLocal(): Promise<ForzarSincronizacionResult> {
  const auth = getStoredApiAuth()
  const clinicId = getCurrentClinicId()
  if (!auth?.token || !clinicId) {
    return {
      ok: false,
      patients: 0,
      acceptedPatients: 0,
      pending: 0,
      localPatients: 0,
      appointments: 0,
      error: 'Inicie sesión para forzar la sincronización.',
    }
  }

  const { rowBelongsToClinicScope } = await import('@/services/clinicLocalIsolation')
  const [patientRows, appointmentCount] = await Promise.all([
    db.patients.toArray(),
    db.appointments.count(),
  ])
  const ownPatients = patientRows.filter(
    (row) => !row.clinicId || rowBelongsToClinicScope(row.clinicId, clinicId),
  )
  const pending = ownPatients.filter((row) => row.pendingSync === true || !row.lastSyncedAt).length

  try {
    const pushed = await pushAllLocal(clinicId)
    if (!pushed.ok) {
      return {
        ok: false,
        patients: 0,
        acceptedPatients: 0,
        pending,
        localPatients: ownPatients.length,
        appointments: appointmentCount,
        clinicId,
        error: 'El servidor rechazó el POST /api/sync/clinical.',
      }
    }
    await pushClinicSnapshotLocal(clinicId).catch(() => false)
    // Preferir slim (full=0): evita OOM; luego blobs en segundo plano.
    let pulled = await pullAndMerge(false)
    if (pulled.ok && pulled.patients === 0) {
      pulled = await pullAndMerge(true)
    } else if (pulled.ok) {
      void pullAndMerge(true).catch(() => undefined)
    }
    await syncCitasToLocalStorage()
    renderCitas()
    const { recordPullSuccess, recordPullFailure } = await import('@/services/clinicalSyncHealth')
    if (pulled.ok) {
      recordPullSuccess(clinicId, pulled.patients)
    } else {
      recordPullFailure(clinicId, pulled.error, pulled.code)
    }
    const stillPending = (await db.patients.toArray()).filter(
      (row) =>
        (!row.clinicId || rowBelongsToClinicScope(row.clinicId, clinicId)) &&
        (row.pendingSync === true || !row.lastSyncedAt),
    ).length
    return {
      ok: pulled.ok,
      patients: pulled.patients,
      acceptedPatients: pushed.acceptedPatients,
      pending: stillPending,
      localPatients: ownPatients.length,
      appointments: appointmentCount,
      clinicId,
      error: pulled.ok ? undefined : 'La subida llegó, pero no se pudo volver a bajar el listado.',
    }
  } catch (error) {
    const { recordPullFailure } = await import('@/services/clinicalSyncHealth')
    recordPullFailure(
      clinicId,
      error instanceof Error ? error.message : 'No se pudo sincronizar.',
    )
    return {
      ok: false,
      patients: 0,
      acceptedPatients: 0,
      pending,
      localPatients: ownPatients.length,
      appointments: appointmentCount,
      clinicId,
      error: error instanceof Error ? error.message : 'No se pudo sincronizar.',
    }
  }
}
