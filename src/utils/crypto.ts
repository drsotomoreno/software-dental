/** Utilidades para hash e inmutabilidad (Ley 527) */

import {
  isCanonicalUuid,
  isKioskOriginId,
  linkPatientSyncIdentity,
} from '../../shared/patientIdentity.js'

export async function computeContentHash(content: string): Promise<string> {
  const encoder = new TextEncoder()
  const data = encoder.encode(content)
  const hashBuffer = await crypto.subtle.digest('SHA-256', data)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function serializeForHash(obj: unknown): string {
  return JSON.stringify(obj, Object.keys(obj as object).sort())
}

export function formatCurrency(amount: number, currency = 'COP'): string {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency,
    minimumFractionDigits: 0,
  }).format(amount)
}

export function formatDate(date: string | Date): string {
  return new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(date))
}

export function generateId(): string {
  return crypto.randomUUID()
}

/**
 * No abre una segunda persona.
 * Si ya hay UUID canónico, `kiosk-…` queda solo como kioskOriginId.
 * Si no hay ningún id, recién ahí se genera un UUID.
 */
export function assignPatientSyncId(
  currentSyncId?: string | null,
  canonicalSyncId?: string | null,
): { syncId: string; kioskOriginId?: string } {
  const current = String(currentSyncId || '').trim()
  const canonical = String(canonicalSyncId || '').trim()
  if (canonical && isCanonicalUuid(canonical)) {
    const linked = linkPatientSyncIdentity(
      canonical,
      isKioskOriginId(current) ? current : canonical,
      isKioskOriginId(current) ? current : undefined,
    )
    return { syncId: linked.syncId, kioskOriginId: linked.kioskOriginId }
  }
  if (current) {
    return {
      syncId: current,
      kioskOriginId: isKioskOriginId(current) ? current : undefined,
    }
  }
  return { syncId: generateId() }
}
