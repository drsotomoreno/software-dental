/**
 * Pasa un valorado a historia completa de forma atómica:
 * valuationDraft + clinicalDraft + valuationOnly=false + push de sync.
 * No afirma éxito si el paciente sigue pendingSync tras el ciclo.
 */
import { db } from '@/db/database'
import type { ClinicalRecordFormData } from '@/types/clinicalRecord'
import type { OdontogramData } from '@/types/odontogram'
import type { Patient, PatientPhase } from '@/types/patient'
import { DEFAULT_PATIENT_PHASE } from '@/types/patient'
import { toDexiePrimaryKey } from '@/utils/patientId'
import {
  savePatientClinicalDraft,
  savePatientValuationDraft,
} from '@/utils/patientClinicalDraft'
import { mergeKioskIntakeIntoClinicalForm } from '../../shared/kioskIntakeBridge.js'

export type PromoteValuatedInput = {
  /** Ruta Dexie / syncId del paciente. */
  patientRouteId: string
  /** Clave primaria Dexie si ya se conoce. */
  patientDexieId?: string | number | null
  clinicalData: ClinicalRecordFormData
  odontogram?: OdontogramData | null
  budgetAccepted?: boolean
  /** Paciente con anamnesis corta de tableta (opcional). */
  patient?: Pick<Patient, 'kioskIntakeSignature'> & { anamnesis?: unknown } | null
  /** Si false, solo escribe Dexie (tests). Default true. */
  sync?: boolean
}

export type PromoteValuatedResult = {
  ok: boolean
  patientRouteId: string
  phase: PatientPhase
  valuationOnly: false
  pendingSync: boolean
  reason?: string
}

function resolvePhase(budgetAccepted: boolean): PatientPhase {
  return budgetAccepted ? 'TRATAMIENTO_ACEPTADO' : DEFAULT_PATIENT_PHASE
}

/**
 * Cuerpo puro: construye el formulario a persistir (merge kiosco + clínica).
 * Exportado para tests sin Dexie.
 */
export function buildPromoteClinicalForm(
  clinicalData: ClinicalRecordFormData,
  patient?: PromoteValuatedInput['patient'],
): ClinicalRecordFormData {
  return mergeKioskIntakeIntoClinicalForm(patient ?? null, clinicalData) as ClinicalRecordFormData
}

export async function promoteValuatedToFullHistory(
  input: PromoteValuatedInput,
): Promise<PromoteValuatedResult> {
  const patientRouteId = String(input.patientRouteId || '').trim()
  if (!patientRouteId) {
    return {
      ok: false,
      patientRouteId: '',
      phase: DEFAULT_PATIENT_PHASE,
      valuationOnly: false,
      pendingSync: true,
      reason: 'Falta el identificador del paciente.',
    }
  }

  const phase = resolvePhase(Boolean(input.budgetAccepted))
  const form = buildPromoteClinicalForm(input.clinicalData, input.patient)
  const now = new Date().toISOString()

  const valuationSave = await savePatientValuationDraft(patientRouteId, form, {
    source: 'manual_flush',
  })
  if (!valuationSave.ok && valuationSave.reason) {
    // Guard vacío sobre historia rica: seguir con clinical si ya hay contenido.
  }

  const clinicalSave = await savePatientClinicalDraft(
    patientRouteId,
    form,
    input.odontogram ?? null,
    { source: 'manual_flush' },
  )
  if (!clinicalSave.ok) {
    return {
      ok: false,
      patientRouteId,
      phase,
      valuationOnly: false,
      pendingSync: true,
      reason: clinicalSave.reason || 'No se pudo guardar la historia clínica.',
    }
  }

  const dexieKey =
    input.patientDexieId != null && String(input.patientDexieId).trim()
      ? toDexiePrimaryKey(String(input.patientDexieId))
      : toDexiePrimaryKey(patientRouteId)

  const updated = await db.patients.update(dexieKey, {
    valuationOnly: false,
    phase,
    treatmentCompleted: false,
    updatedAt: now,
  })

  // Si la clave Dexie no coincidió, intentar por syncId.
  if (updated === 0) {
    const bySync = await db.patients.where('syncId').equals(patientRouteId).first()
    if (bySync?.id != null) {
      await db.patients.update(bySync.id, {
        valuationOnly: false,
        phase,
        treatmentCompleted: false,
        updatedAt: now,
      })
    } else {
      return {
        ok: false,
        patientRouteId,
        phase,
        valuationOnly: false,
        pendingSync: true,
        reason: 'No se encontró el paciente local para actualizar valuationOnly.',
      }
    }
  }

  const online =
    typeof navigator === 'undefined' ? true : navigator.onLine !== false

  let pendingSync = false
  if (input.sync !== false) {
    if (online) {
      try {
        const { runClinicalSyncCycle } = await import('@/services/clinicalSyncService')
        await runClinicalSyncCycle()
      } catch {
        // Dexie ya tiene el flag; reportamos pending.
      }
    }
    const row =
      (await db.patients.where('syncId').equals(patientRouteId).first()) ||
      (await db.patients.get(dexieKey))
    pendingSync = Boolean(row?.pendingSync === true || (row && !row.lastSyncedAt))
  }

  if (pendingSync && online && input.sync !== false) {
    return {
      ok: false,
      patientRouteId,
      phase,
      valuationOnly: false,
      pendingSync: true,
      reason:
        'La historia se guardó en este equipo, pero aún no se confirmó en el servidor. Use Forzar sincronización y verifique Pacientes Activos.',
    }
  }

  return {
    ok: true,
    patientRouteId,
    phase,
    valuationOnly: false,
    pendingSync,
    reason: pendingSync
      ? 'Sin red: quedó en este equipo como historia completa; se subirá al reconectar.'
      : undefined,
  }
}
