/**
 * Drena colas clínicas pendientes al arrancar y al recuperar red.
 * - emrV2Outbox → PATCH /api/v2/
 * - sync_queue / drafts → scheduleClinicalSync (push legado)
 */

let started = false

export async function drainClinicalOutboxes(): Promise<{
  emrProcessed: number
  emrRemaining: number
}> {
  let emrProcessed = 0
  let emrRemaining = 0
  try {
    const { flushEmrV2Outbox } = await import('@/services/emrV2Client')
    const result = await flushEmrV2Outbox()
    emrProcessed = result.processed
    emrRemaining = result.remaining
  } catch (error) {
    console.warn(
      '[Outbox] No se pudo drenar emrV2Outbox:',
      error instanceof Error ? error.message : error,
    )
  }

  try {
    const { scheduleClinicalSync } = await import('@/services/clinicalSyncService')
    scheduleClinicalSync(250)
  } catch (error) {
    console.warn(
      '[Outbox] No se pudo encolar sync_queue:',
      error instanceof Error ? error.message : error,
    )
  }

  return { emrProcessed, emrRemaining }
}

/** Idempotente: un solo listener `online` por pestaña. */
export function startClinicalOutboxDrain(): () => void {
  if (typeof window === 'undefined') return () => undefined
  void drainClinicalOutboxes()
  if (started) return () => undefined
  started = true
  const onOnline = () => {
    void drainClinicalOutboxes()
  }
  window.addEventListener('online', onOnline)
  return () => {
    window.removeEventListener('online', onOnline)
    started = false
  }
}
