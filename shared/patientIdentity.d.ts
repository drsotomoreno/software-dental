export function collapseName(value: unknown): string
export function isKioskOriginId(value: unknown): boolean
export function isCanonicalUuid(value: unknown): boolean
export function isSyntheticSyncDocument(value: unknown): boolean
export function splitFullName(
  firstName: unknown,
  lastName: unknown,
): { firstName: string; lastName: string }
export function normalizeBirthDate(value: unknown): string
export function shouldRefuseKioskGhost(syncId: unknown, documentNumber: unknown): boolean
export function linkPatientSyncIdentity(
  localSyncId: unknown,
  remoteSyncId: unknown,
  localOriginId?: unknown,
): { syncId: string; kioskOriginId: string | undefined }
export function draftAliasKeys(identity: Record<string, unknown> | null | undefined): string[]
export function pickNewestConsistentDraft<T>(rows: T[] | null | undefined): T | null
export function shouldAdoptIncomingValuation(
  current: unknown,
  incoming: unknown,
  dirty: boolean,
): boolean
