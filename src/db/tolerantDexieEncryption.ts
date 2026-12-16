/**
 * Cifrado Dexie tolerante: un registro ilegible no tumba toArray()/useLiveQuery.
 *
 * dexie-encrypted lanza en decryptWithNacl → Array.map en getMany/query →
 * "Unexpected Application Error" en /agenda (p. ej. usePatientsList).
 *
 * Las tablas de agenda (appointments, scheduleColumns, scheduleBlocks) NO están
 * cifradas; el fallo afectaba patients/clinicalRecords/odontograms/drafts.
 * GlobalErrorBoundary / purge pueden empeorar la UX tras el crash.
 */
import Dexie from 'dexie'
import {
  cryptoOptions,
  clearEncryptedTables,
  type EncryptionOption,
} from 'dexie-encrypted'
import { applyMiddlewareWithCustomEncryption } from 'dexie-encrypted/dist/applyMiddleware.js'
import { encryptWithNacl, decryptWithNacl } from 'dexie-encrypted/dist/encryptionMethods.js'

export const MHD_DECRYPT_FAILED = '__mhdDecryptFailed' as const

export type DecryptFailedStub = {
  [MHD_DECRYPT_FAILED]: true
  __encryptedData?: undefined
}

export function isDexieDecryptError(error: unknown): boolean {
  const message = String(
    (error as { message?: string })?.message || error || '',
  )
  return /Dexie-encrypted was unable to decrypt an entity/i.test(message)
}

export function isDecryptFailedStub(value: unknown): value is DecryptFailedStub & Record<string, unknown> {
  return Boolean(
    value &&
      typeof value === 'object' &&
      (value as DecryptFailedStub)[MHD_DECRYPT_FAILED] === true,
  )
}

/** Entidades con payload clínico usable (no stub de cuarentena). */
export function isUsableDecryptedEntity<T extends object>(value: T | null | undefined): value is T {
  if (!value || typeof value !== 'object') return false
  return !isDecryptFailedStub(value)
}

export function decryptWithNaclTolerant(
  encryptionKey: Uint8Array,
  encryptedArray: Uint8Array,
): Record<string, unknown> {
  try {
    return decryptWithNacl(encryptionKey, encryptedArray) as Record<string, unknown>
  } catch (error) {
    if (!isDexieDecryptError(error)) throw error
    console.warn(
      '[mhd-encryption] Registro local ilegible (clave distinta o dato corrupto). Se aísla sin abortar la consulta.',
      error,
    )
    return { [MHD_DECRYPT_FAILED]: true }
  }
}

const quarantineQueued = new WeakMap<Dexie, Set<string>>()

function quarantineKey(tableName: string, primaryKey: string | number): string {
  return `${tableName}:${String(primaryKey)}`
}

/**
 * Borra en background filas locales que no se pudieron descifrar.
 * No toca el servidor: el pull volverá a poblar patients/drafts válidos.
 */
export function queueQuarantineUndecryptableRow(
  db: Dexie,
  tableName: string,
  primaryKey: string | number | null | undefined,
): void {
  if (primaryKey == null || primaryKey === '') return
  let pending = quarantineQueued.get(db)
  if (!pending) {
    pending = new Set()
    quarantineQueued.set(db, pending)
  }
  const key = quarantineKey(tableName, primaryKey)
  if (pending.has(key)) return
  pending.add(key)

  void (async () => {
    try {
      await db.table(tableName).delete(primaryKey)
      console.warn(
        `[mhd-encryption] Cuarentena local: eliminado ${tableName} id=${String(primaryKey)} (indescifrable).`,
      )
    } catch (error) {
      console.warn('[mhd-encryption] No se pudo cuarentenar fila indescifrable:', error)
    } finally {
      pending?.delete(key)
    }
  })()
}

export function filterAndQuarantineDecryptFailures<T extends { id?: string | number }>(
  db: Dexie,
  tableName: string,
  rows: T[],
): T[] {
  const usable: T[] = []
  for (const row of rows) {
    if (isDecryptFailedStub(row)) {
      queueQuarantineUndecryptableRow(db, tableName, row.id)
      continue
    }
    usable.push(row)
  }
  return usable
}

export const ENCRYPTED_TABLE_SETTINGS = {
  patients: cryptoOptions.NON_INDEXED_FIELDS,
  clinicalRecords: cryptoOptions.NON_INDEXED_FIELDS,
  odontograms: cryptoOptions.NON_INDEXED_FIELDS,
  patientClinicalDrafts: cryptoOptions.NON_INDEXED_FIELDS,
} as const satisfies Record<string, EncryptionOption<unknown>>

/**
 * Igual que applyEncryptionMiddleware, pero decrypt no lanza en entidad ilegible.
 */
export function applyTolerantEncryptionMiddleware<T extends Dexie>(
  db: T,
  encryptionKey: Uint8Array | Promise<Uint8Array>,
  onKeyChange: (database: T) => Promise<unknown>,
): void {
  applyMiddlewareWithCustomEncryption({
    db,
    encryptionKey,
    tableSettings: ENCRYPTED_TABLE_SETTINGS,
    encrypt: encryptWithNacl,
    decrypt: decryptWithNaclTolerant,
    onKeyChange,
  })
}

export { cryptoOptions, clearEncryptedTables, encryptWithNacl, decryptWithNacl }
