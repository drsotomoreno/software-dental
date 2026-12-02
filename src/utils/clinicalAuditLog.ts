import { db } from '@/db/database'
import { getStoredApiAuth } from '@/services/apiAuthService'
import { getCurrentClinicId } from '@/services/clinicalSyncState'
import type { ClinicalAuditLogEntry, ClinicalAuditSource } from '@/types/patientClinicalDraft'
import { generateId } from '@/utils/crypto'
import { detectChangedClinicalSections } from '../../shared/clinicalFormHash.js'

export async function appendClinicalAuditLog(input: {
  patientSyncId: string
  clinicalRevision: number
  contentHash: string
  changedSections?: string[]
  previousForm?: unknown
  nextForm?: unknown
  source: ClinicalAuditSource
}): Promise<ClinicalAuditLogEntry | null> {
  const patientSyncId = String(input.patientSyncId || '').trim()
  if (!patientSyncId) return null

  const auth = getStoredApiAuth()
  const changedSections =
    input.changedSections ??
    detectChangedClinicalSections(input.previousForm, input.nextForm)

  const planOrBudgetTouched = changedSections.some((section) =>
    ['treatmentPlan', 'budgetItems', 'budget', 'orthodonticsBudget', 'dentalImplantsBudget'].includes(
      section,
    ),
  )
  const prevForm =
    input.previousForm && typeof input.previousForm === 'object'
      ? (input.previousForm as Record<string, unknown>)
      : null
  const nextForm =
    input.nextForm && typeof input.nextForm === 'object'
      ? (input.nextForm as Record<string, unknown>)
      : null

  const anamnesis =
    nextForm?.anamnesis && typeof nextForm.anamnesis === 'object'
      ? (nextForm.anamnesis as Record<string, unknown>)
      : {}
  const chief = String(anamnesis.chiefComplaint || '').trim().slice(0, 160)
  const planLabels = Array.isArray(nextForm?.treatmentPlan)
    ? nextForm.treatmentPlan
        .map((item) => String((item as { procedure?: string })?.procedure || '').trim())
        .filter(Boolean)
        .slice(0, 6)
    : []
  const diagnosisCount = Array.isArray(nextForm?.diagnoses) ? nextForm.diagnoses.length : 0
  const allergies =
    anamnesis.allergies && typeof anamnesis.allergies === 'object'
      ? (anamnesis.allergies as Record<string, unknown>)
      : {}
  const actorOrigin = String(auth?.user?.email || input.source || 'local')
  const changeSummary = [
    `origen: ${actorOrigin}`,
    changedSections.length ? `secciones: ${changedSections.join(', ')}` : 'sin cambio de sección',
    chief ? `motivo: ${chief}` : '',
    planLabels.length ? `plan: ${planLabels.join('; ')}` : '',
    diagnosisCount ? `diagnósticos: ${diagnosisCount}` : '',
  ]
    .filter(Boolean)
    .join(' · ')

  const entry: ClinicalAuditLogEntry = {
    id: generateId(),
    patientSyncId,
    clinicaId: getCurrentClinicId() || String(auth?.user?.clinicId || ''),
    userId: String(auth?.user?.id || ''),
    userEmail: String(auth?.user?.email || ''),
    clinicalRevision: Math.max(0, Number(input.clinicalRevision) || 0),
    contentHash: String(input.contentHash || ''),
    changedSections,
    source: input.source,
    actorOrigin,
    changeSummary,
    valuationSnapshot: {
      chiefComplaint: chief,
      diagnosisCount,
      planLabels,
      allergyReported: Boolean(String(allergies.medications || '').trim()) || anamnesis.allergiesNoReporta === false,
    },
    createdAt: new Date().toISOString(),
    ...(planOrBudgetTouched
      ? {
          beforeSnapshot: prevForm
            ? {
                treatmentPlan: prevForm.treatmentPlan,
                budgetItems: prevForm.budgetItems,
                budget: prevForm.budget,
              }
            : null,
          afterSnapshot: nextForm
            ? {
                treatmentPlan: nextForm.treatmentPlan,
                budgetItems: nextForm.budgetItems,
                budget: nextForm.budget,
              }
            : null,
        }
      : {}),
  }

  try {
    await db.clinicalAuditLogs.add(entry)
  } catch (error) {
    console.warn('[ClinicalAudit] No se pudo escribir bitácora local', error)
  }

  return entry
}

export async function listPendingClinicalAuditLogs(limit = 200): Promise<ClinicalAuditLogEntry[]> {
  try {
    const rows = await db.clinicalAuditLogs.orderBy('createdAt').reverse().limit(limit * 2).toArray()
    return rows.filter((row) => !(row as ClinicalAuditLogEntry & { pushedAt?: string }).pushedAt).slice(0, limit)
  } catch {
    return []
  }
}

/** Tras ack de /api/sync/push: la bitácora ya está en clinical_audit_logs del servidor. */
export async function acknowledgeClinicalAuditLogsPush(
  entries: ClinicalAuditLogEntry[],
  acceptedCount: number,
): Promise<number> {
  const n = Math.max(0, Math.min(Number(acceptedCount) || 0, entries.length))
  if (n === 0) return 0
  const now = new Date().toISOString()
  let marked = 0
  for (const entry of entries.slice(0, n)) {
    if (!entry?.id) continue
    try {
      await db.clinicalAuditLogs.update(entry.id, { pushedAt: now } as Partial<ClinicalAuditLogEntry>)
      marked += 1
    } catch {
      try {
        await db.clinicalAuditLogs.delete(entry.id)
        marked += 1
      } catch {
        /* la próxima sync reintentará */
      }
    }
  }
  return marked
}
