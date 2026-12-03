/** Reglas puras de merge / heal de agenda (testeables sin Dexie). */

/**
 * Ack legado solo si ESA entidad se envió y el servidor contó al menos esas filas.
 * Un push solo-agenda (0 pacientes) no puede marcar las citas como guardadas.
 */
export function isLegacyEntityAck(input: {
  sent: number
  acceptedCount: number
  acceptedIdCount: number
  rejected: number
}): boolean {
  if (input.sent <= 0) return false
  if (input.rejected !== 0) return false
  if (input.acceptedIdCount > 0) return false
  return input.acceptedCount >= input.sent
}

/** Pure: ids de silla referenciados por citas/bloqueos activos que faltan en known. */
export function planMissingScheduleColumnIds(
  knownColumnIds: Iterable<string>,
  referencedColumnIds: Iterable<string | undefined | null>,
): string[] {
  const known = new Set(
    [...knownColumnIds].map((id) => String(id || '').trim()).filter(Boolean),
  )
  const missing = new Set<string>()
  for (const raw of referencedColumnIds) {
    const id = String(raw || '').trim()
    if (!id || known.has(id)) continue
    missing.add(id)
  }
  return [...missing]
}

/**
 * Nombres+ids del seed automático antiguo. Solo estas filas intactas pueden podarse.
 * Si el usuario renombró (p. ej. silla-1 → «Consultorio 1»), NUNCA se toca.
 */
export const FACTORY_SEED_SCHEDULE_COLUMNS = [
  { id: 'silla-1', name: 'Silla 1' },
  { id: 'silla-2', name: 'Silla 2' },
  { id: 'consultorio-3', name: 'Consultorio 3' },
] as const

export function isUnalteredFactorySeedColumn(column: {
  id?: string | null
  name?: string | null
}): boolean {
  const id = String(column.id || '').trim()
  const name = String(column.name || '').trim()
  return FACTORY_SEED_SCHEDULE_COLUMNS.some((seed) => seed.id === id && seed.name === name)
}

const FACTORY_SEED_NAMES = new Set(
  FACTORY_SEED_SCHEDULE_COLUMNS.map((seed) => seed.name),
)

/** Nombre típico del seed automático («Silla 1», etc.). */
export function isFactorySeedChairName(name?: string | null): boolean {
  return FACTORY_SEED_NAMES.has(String(name || '').trim())
}

/**
 * Pure: ids de seed fantasma a eliminar.
 * Conserva sillas del usuario (cualquier nombre propio, p. ej. Consultorio 1 / 2).
 */
export function planUnusedDefaultSeedColumnIds(
  activeColumns: Iterable<{ id?: string | null; name?: string | null }>,
  referencedColumnIds: Iterable<string | undefined | null>,
): string[] {
  const active = [...activeColumns]
  const hasUserOwned = active.some((column) => !isUnalteredFactorySeedColumn(column))
  if (!hasUserOwned) return []

  const used = new Set(
    [...referencedColumnIds].map((id) => String(id || '').trim()).filter(Boolean),
  )
  return active
    .filter((column) => {
      if (!isUnalteredFactorySeedColumn(column)) return false
      const id = String(column.id || '').trim()
      return Boolean(id) && !used.has(id)
    })
    .map((column) => String(column.id).trim())
}

/**
 * Stamp LWW de agenda — mismo criterio que server clinicalSyncStore.stamp:
 * max(deletedAt, updatedAt). No usa serverUpdatedAt (el servidor tampoco).
 */
export function agendaLwwStamp(value: {
  updatedAt?: string | null
  deletedAt?: string | null
}): number {
  const deleted = Date.parse(String(value.deletedAt || '')) || 0
  const updated = Date.parse(String(value.updatedAt || '')) || 0
  return Math.max(deleted, updated)
}

/** @deprecated alias; preferir agendaLwwStamp para simetría servidor. */
export function stampOfAgendaEntity(value: {
  updatedAt?: string | null
  deletedAt?: string | null
  serverUpdatedAt?: string | null
}): number {
  return agendaLwwStamp(value)
}

/** Marca de tumba remota: solo deletedAt / serverUpdatedAt (no updatedAt genérico). */
export function remoteTombstoneStamp(remote: {
  deletedAt?: string | null
  serverUpdatedAt?: string | null
}): number {
  const deleted = Date.parse(String(remote.deletedAt || '')) || 0
  const server = Date.parse(String(remote.serverUpdatedAt || '')) || 0
  return Math.max(deleted, server)
}

/** Antigüedad del cambio local pendiente: updatedAt / deletedAt. */
export function localPendingEditStamp(local: {
  updatedAt?: string | null
  deletedAt?: string | null
}): number {
  return agendaLwwStamp(local)
}

/**
 * ¿Debe el pull aplicar el remoto sobre el local?
 * Simétrico a server `stamp(next) >= stamp(prev)`: empate → remoto gana.
 */
export function shouldApplyRemoteAgendaUpdate(
  remote: { updatedAt?: string | null; deletedAt?: string | null },
  local: { updatedAt?: string | null; deletedAt?: string | null },
): boolean {
  return agendaLwwStamp(remote) >= agendaLwwStamp(local)
}

/**
 * El nombre de silla lo decide el usuario.
 * Nunca permitir que un nombre de fábrica («Silla 1») pise un rename local
 * (p. ej. «Consultorio 1»), aunque el remoto traiga stamp más nuevo.
 */
export function resolveUserOwnedChairName(input: {
  localName?: string | null
  remoteName?: string | null
  columnId?: string | null
  localStamp?: number
  remoteStamp?: number
}): string {
  const localName = String(input.localName || '').trim()
  const remoteName = String(input.remoteName || '').trim()
  if (!localName) return remoteName
  if (!remoteName || localName === remoteName) return localName

  const localIsFactory = isUnalteredFactorySeedColumn({
    id: input.columnId,
    name: localName,
  })
  // Usuario ya personalizó: fábrica remota no puede revertir el nombre.
  if (!localIsFactory && isFactorySeedChairName(remoteName)) {
    return localName
  }
  const localStamp = Number(input.localStamp) || 0
  const remoteStamp = Number(input.remoteStamp) || 0
  if (localStamp >= remoteStamp) return localName
  return remoteName
}

/**
 * Aplica resolveUserOwnedChairName sobre la fila mergeada.
 */
export function preferLocalChairNameOnStampTie<
  T extends { id?: string; name?: string; updatedAt?: string | null; deletedAt?: string | null },
>(
  local: { id?: string; name?: string; updatedAt?: string | null; deletedAt?: string | null },
  applied: T,
): T {
  const resolved = resolveUserOwnedChairName({
    localName: local.name,
    remoteName: applied.name,
    columnId: local.id || applied.id,
    localStamp: agendaLwwStamp(local),
    remoteStamp: agendaLwwStamp(applied),
  })
  if (resolved === String(applied.name || '').trim()) return applied
  return { ...applied, name: resolved }
}

/**
 * pendingSync local protege edits en vuelo frente a pull.
 *
 * Tumba remota (deletedAt/serverUpdatedAt) vs edit local (updatedAt):
 * - tumba >= local → aplicar remoto (no skip) — empate alineado al servidor
 * - local estrictamente más nuevo → conservar pendingSync (skip)
 *
 * Sin tumba remota: skip siempre si pendingSync (el LWW normal no aplica aquí;
 * quien llama usa shouldApplyRemoteAgendaUpdate cuando no hay pending).
 */
export function mergeShouldSkipLocal(
  local:
    | { pendingSync?: boolean; updatedAt?: string; deletedAt?: string }
    | undefined,
  remote?: {
    updatedAt?: string
    deletedAt?: string | null
    serverUpdatedAt?: string | null
  } | null,
): boolean {
  if (!local?.pendingSync) return false
  if (!remote?.deletedAt) return true

  const tombstoneAt = remoteTombstoneStamp(remote)
  const localAt = localPendingEditStamp(local)
  // >= : mismo criterio de empate que el servidor (entrante/remoto gana).
  if (tombstoneAt >= localAt) return false
  return true
}

/**
 * Tumba local bloquea remoto vivo (o tumba más vieja).
 * Empate: no bloquea — deja que shouldApplyRemoteAgendaUpdate / merge
 * apliquen el remoto (simétrico a servidor >=).
 */
export function localTombstoneBlocksRemote(
  local?: { deletedAt?: string; updatedAt?: string } | null,
  remote?: { deletedAt?: string | null; updatedAt?: string; serverUpdatedAt?: string | null } | null,
): boolean {
  if (!local?.deletedAt) return false
  if (!remote) return true
  // Solo bloquea si la tumba local es estrictamente más nueva.
  return agendaLwwStamp(local) > agendaLwwStamp(remote)
}
