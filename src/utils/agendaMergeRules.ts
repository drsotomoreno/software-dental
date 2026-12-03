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
 * En empate de stamp (o local ≥ remoto), conservar el nombre de silla local.
 * Evita que un pull con «Silla 1» pise un rename local con el mismo updatedAt.
 */
export function preferLocalChairNameOnStampTie<T extends { name?: string; updatedAt?: string | null; deletedAt?: string | null }>(
  local: { name?: string; updatedAt?: string | null; deletedAt?: string | null },
  applied: T,
): T {
  if (agendaLwwStamp(applied) > agendaLwwStamp(local)) return applied
  const localName = String(local.name || '').trim()
  if (!localName) return applied
  if (localName === String(applied.name || '').trim()) return applied
  return { ...applied, name: local.name }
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
