import { useState, useMemo, useEffect, useRef, type ReactNode } from 'react'
import type {
  BudgetLineItem,
  ClinicalRecordFormData,
  Cie10Diagnosis,
} from '@/types/clinicalRecord'
import {
  syncClinicalDataFromOdontogram,
  syncClinicalDataFromOrthodonticsAnnex,
  syncClinicalDataFromEndodonticsAnnex,
  addManualDiagnosis,
  collectOdontogramCieDiagnoses,
  detachTeethFromDiagnoses,
  diagnosisRecordUsage,
  importOdontogramCieDiagnoses,
  reassignDiagnosticChartCie,
  reassignImportedDiagnosisCie,
  removeDiagnosisFromRecord,
  setDiagnosisType,
  createEmptyOrthodonticsBudget,
  createEmptyDentalImplantsBudget,
} from '@/utils'
import {
  addTreatmentPlanItemToBudget,
  calcBudgetSummary,
  calcClinicalBudgetSummaryWithTax,
  syncTreatmentPlanIntoGeneralBudget,
} from '@/utils/budget'
import { collapseLegacyRehabBudgetVisualLines } from '@/utils/rehabAnnexBudget'
import { collapseTreatmentPlanByProcedure } from '@/utils/treatmentPlanCollapse'
import { buildTreatmentPlanAuthorizationText } from '@/utils/treatmentPlanTabletText'
import { syncRehabPlanItemsIntoGeneralBudget } from '@/utils/treatmentPlanAnnexImport'


/** Ortodoncia y endodoncia sí se sincronizan al plan/presupuesto.
 *  Rehabilitación estética/aclaramiento solo entra con «Importar desde anexos». */
function syncClinicalDataFromAnnexes(data: ClinicalRecordFormData): ClinicalRecordFormData {
  return syncClinicalDataFromOrthodonticsAnnex(syncClinicalDataFromEndodonticsAnnex(data))
}

function budgetLinesSignature(items: BudgetLineItem[]): string {
  return items
    .map((item) =>
      [
        item.id,
        item.treatmentPlanItemId ?? '',
        item.procedure,
        item.cupsCode ?? '',
        item.diagnosisCode ?? '',
        item.diagnosisDescription ?? '',
        item.anatomicalZone ?? '',
        item.toothNumber ?? '',
        item.fdiQuadrant ?? '',
        item.arch ?? '',
        item.quantity,
        item.unitPrice,
        item.source ?? '',
      ].join('\u001f'),
    )
    .join('\u001e')
}

/** Plan §7 agrupado + mismas filas en presupuesto §8 (sin diente a diente). */
function healRehabPlanAndGeneralBudget(data: ClinicalRecordFormData): ClinicalRecordFormData {
  const annexes = normalizeSpecializedAnnexes(data.specializedAnnexes)
  const rehab = annexes.rehabilitationAesthetics
  const treatmentPlan = collapseTreatmentPlanByProcedure(data.treatmentPlan ?? [])
  const hasRehabRows = treatmentPlan.some(
    (item) =>
      item.source === 'rehabilitation_annex' ||
      /carilla|pilar de ppf|p[oó]ntico/i.test(item.procedure ?? ''),
  )
  const nextAnnexes = rehab
    ? {
        ...annexes,
        rehabilitationAesthetics: {
          ...rehab,
          budget: collapseLegacyRehabBudgetVisualLines(rehab.budget),
        },
      }
    : annexes

  if (!hasRehabRows) {
    return {
      ...data,
      treatmentPlan,
      specializedAnnexes: nextAnnexes,
    }
  }

  const synced = syncRehabPlanItemsIntoGeneralBudget(
    treatmentPlan,
    data.budgetItems ?? [],
    data.budget?.discount ?? 0,
    data.orthodonticsBudget,
    data.dentalImplantsBudget,
  )

  return {
    ...data,
    treatmentPlan,
    budgetItems: synced.budgetItems,
    budget: synced.budget,
    specializedAnnexes: nextAnnexes,
  }
}
import type { OdontogramData } from '@/types/odontogram'
import { createEmptyAnamnesis } from '@/types/anamnesis'
import type { Anamnesis } from '@/types/anamnesis'
import { normalizeAnamnesis } from '@/types/anamnesis'
import type { StomatologicalExam } from '@/types/stomatologicalExam'
import type { SpecializedAnnexes } from '@/types/specializedAnnexes'
import {
  createEmptySpecializedAnnexes,
  normalizeSpecializedAnnexes,
} from '@/types/specializedAnnexes'
import { createEmptyStomatologicalExam } from '@/types/stomatologicalExam'
import {
  appendUnassignedDiagnosticChartEntries,
  createEmptyClinicalDiagnosticChart,
  normalizeClinicalDiagnosticChart,
} from '@/types/clinicalDiagnosticChart'
import {
  corregirFechasSesionClinica,
  type EvolutionNote,
} from '@/types/evolutionNote'
import type { UserProfile } from '@/types/user'
import type { SignatureCaptureResult } from '@/types/signature'
import { createEmptyConsent, type SignedConsentRecord } from '@/types/consent'
import {
  createEmptyTreatmentPlanAuthorization,
  type TreatmentPlanAuthorization,
} from '@/types/treatmentPlanAuthorization'
import {
  clinicalFormHasContent,
  formDropsPopulatedSections,
} from '../../../shared/clinicalRecordGuard.js'
import { shouldAdoptIncomingValuation } from '../../../shared/patientIdentity.js'
import { ClinicalPersistenceBadge } from '@/components/clinical/ClinicalPersistenceBadge'
import { AnamnesisForm } from './AnamnesisForm'
import { StomatologicalExamForm } from './StomatologicalExamForm'
import { SpecializedAnnexesForm } from './SpecializedAnnexesForm'
import { EvolutionNotesForm } from './EvolutionNotesForm'
import { InformedConsentForm } from './InformedConsentForm'
import { TreatingDentistSignatureSection } from './TreatingDentistSignatureSection'
import { TreatmentPlanForm } from './TreatmentPlanForm'
import { TreatmentPlanAuthorizationForm } from './TreatmentPlanAuthorizationForm'
import { BudgetForm } from './BudgetForm'
import { PaymentControlForm } from './PaymentControlForm'
import { Odontogram } from '@/components/odontogram'
import { usePermisos } from '@/hooks/usePermisos'
import { DiagnosticOdontogramSection } from '@/components/clinical/diagnostics'
import { DiagnosticAidsSection } from './DiagnosticAidsSection'

interface ClinicalHistoryFormProps {
  initialData?: Partial<ClinicalRecordFormData>
  odontogram?: OdontogramData | null
  onChange: (data: ClinicalRecordFormData) => void
  disabled?: boolean
  /** Si es true, congela también odontograma, plan y exámenes. Por defecto no: Res. 1995/1999. */
  lockLivingChart?: boolean
  /** Indicador de sync nube para la tarjeta 7 unificada. */
  cloudSyncStatus?:
    | 'idle'
    | 'syncing'
    | 'saved'
    | 'pending_offline'
    | 'pending_sync'
    | 'conflict'
    | 'error'
  professionalName?: string
  professionalLicense?: string
  authorUserId?: string
  authorEmail?: string
  activeSection?: string
  exportSection?: ReactNode
  onOdontogramChange?: (data: OdontogramData) => void
  patientId?: string
  encounterId?: string
  clinicalRecordId?: string | number
  clinicalUser?: UserProfile | null
  patientName?: string
  patientDocument?: string
  patientDocumentType?: string
  patientDocumentNumber?: string
  patientBirthDate?: string
  patientGender?: string
  patientRegime?: string
  patientMunicipalityCode?: string
  patientEmail?: string
  canSignMainHistory?: boolean
  savedSignature?: SignatureCaptureResult | null
  onSaveProfileSignature?: (capture: SignatureCaptureResult) => Promise<void>
  onRegisterMainHistorySignature?: (
    capture: SignatureCaptureResult,
    password: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>
  /** Persistencia inmediata tras sellar/revocar un consentimiento individual. */
  onConsentImmediatePersist?: (
    consents: SignedConsentRecord[],
  ) => void | Promise<void>
}

function showClinicalSection(activeSection: string, section: string): boolean {
  const normalized = activeSection === 'control-pagos' ? 'plan-pagos' : activeSection
  return normalized === 'all' || normalized === section
}

export function createEmptyClinicalForm(
  professionalLicense = '',
  professionalRegistry = '',
): ClinicalRecordFormData {
  return {
    anamnesis: createEmptyAnamnesis(),
    stomatologicalExam: createEmptyStomatologicalExam(),
    specializedAnnexes: createEmptySpecializedAnnexes(),
    diagnosticChart: createEmptyClinicalDiagnosticChart(),
    diagnoses: [],
    diagnosisNotes: '',
    findings: '',
    treatmentPlan: [],
    treatmentPlanNotes: '',
    budgetItems: [],
    orthodonticsBudget: createEmptyOrthodonticsBudget(),
    dentalImplantsBudget: createEmptyDentalImplantsBudget(),
    budget: { subtotal: 0, discount: 0, total: 0, currency: 'COP' },
    paymentPlan: [],
    paymentControl: [],
    paymentControlLines: [],
    orthodonticsPaymentControl: [],
    evolutionNotes: [],
    informedConsent: createEmptyConsent(professionalLicense, professionalRegistry),
    informedConsents: [],
    treatmentPlanAuthorization: createEmptyTreatmentPlanAuthorization(professionalLicense),
  }
}

export function ClinicalHistoryForm({
  initialData,
  odontogram,
  onChange,
  disabled = false,
  lockLivingChart = false,
  cloudSyncStatus = 'idle',
  professionalName = '',
  professionalLicense = '',
  authorUserId = '',
  authorEmail = '',
  activeSection = 'all',
  exportSection,
  onOdontogramChange,
  patientId = '',
  encounterId = '',
  clinicalRecordId,
  clinicalUser = null,
  patientName = '',
  patientDocument = '',
  patientDocumentType = '',
  patientDocumentNumber = '',
  patientBirthDate = '',
  patientGender = '',
  patientRegime = '',
  patientMunicipalityCode = '',
  canSignMainHistory = false,
  savedSignature = null,
  onSaveProfileSignature,
  onRegisterMainHistorySignature,
  onConsentImmediatePersist,
}: ClinicalHistoryFormProps) {
  const snapshotLocked = disabled
  const livingLocked = lockLivingChart
  const { puedeEditarClinica, rethusFirma } = usePermisos()
  const edicionClinicaBloqueada = !puedeEditarClinica
  const [form, setForm] = useState<ClinicalRecordFormData>(() => {
    const emptyForm = createEmptyClinicalForm(professionalLicense)
    const base = {
      ...emptyForm,
      ...initialData,
      anamnesis: normalizeAnamnesis({ ...emptyForm.anamnesis, ...initialData?.anamnesis }),
      diagnosticChart: normalizeClinicalDiagnosticChart(initialData?.diagnosticChart),
      specializedAnnexes: normalizeSpecializedAnnexes(
        initialData?.specializedAnnexes ?? emptyForm.specializedAnnexes,
      ),
      treatmentPlan: initialData?.treatmentPlan ?? emptyForm.treatmentPlan,
      budgetItems: initialData?.budgetItems ?? emptyForm.budgetItems,
      evolutionNotes: corregirFechasSesionClinica(initialData?.evolutionNotes),
    }
    try {
      return healRehabPlanAndGeneralBudget(syncClinicalDataFromAnnexes(base))
    } catch {
      return healRehabPlanAndGeneralBudget(base)
    }
  })

  const orthodonticsSyncRef = useRef(false)
  const loadedBudgetIdsRef = useRef<string | null>(null)
  if (loadedBudgetIdsRef.current === null) {
    loadedBudgetIdsRef.current = (initialData?.budgetItems ?? [])
      .map((item) => item.id)
      .join('\0')
  }

  const odontogramSyncRef = useRef<string>('')
  const onChangeRef = useRef(onChange)
  const disabledRef = useRef(disabled)
  const loadedPatientIdRef = useRef(patientId)
  const lastAppliedRef = useRef<ClinicalRecordFormData | null>(null)
  const formRef = useRef(form)
  const latestInitialRef = useRef(initialData)
  formRef.current = form
  latestInitialRef.current = initialData
  onChangeRef.current = onChange
  disabledRef.current = disabled

  const publishFormRef = useRef<(next: ClinicalRecordFormData) => void>(() => {})
  publishFormRef.current = (next) => {
    const source = latestInitialRef.current
    if (source && formDropsPopulatedSections(source, next)) return
    onChangeRef.current(next)
  }

  useEffect(() => {
    if (!initialData || !patientId) return
    const samePatient = loadedPatientIdRef.current === patientId
    const dirty =
      samePatient &&
      lastAppliedRef.current != null &&
      formRef.current !== lastAppliedRef.current
    const adoptIncoming = shouldAdoptIncomingValuation(formRef.current, initialData, dirty)
    const recoverBlankForm =
      samePatient &&
      !clinicalFormHasContent(formRef.current) &&
      clinicalFormHasContent(initialData)
    const adoptRicherChart =
      samePatient && formDropsPopulatedSections(initialData, formRef.current)
    if (samePatient && !recoverBlankForm && !adoptRicherChart && !adoptIncoming) return
    loadedPatientIdRef.current = patientId

    const emptyForm = createEmptyClinicalForm(professionalLicense)
    const base = {
      ...emptyForm,
      ...initialData,
      anamnesis: normalizeAnamnesis({ ...emptyForm.anamnesis, ...initialData?.anamnesis }),
      diagnosticChart: normalizeClinicalDiagnosticChart(initialData?.diagnosticChart),
      specializedAnnexes: normalizeSpecializedAnnexes(
        initialData?.specializedAnnexes ?? emptyForm.specializedAnnexes,
      ),
      treatmentPlan: initialData.treatmentPlan ?? emptyForm.treatmentPlan,
      budgetItems: initialData.budgetItems ?? emptyForm.budgetItems,
      evolutionNotes: corregirFechasSesionClinica(initialData?.evolutionNotes),
    }

    try {
      const synced = healRehabPlanAndGeneralBudget(syncClinicalDataFromAnnexes(base))
      lastAppliedRef.current = synced
      setForm(synced)
      if (!disabledRef.current) {
        const loadedIds = (initialData.budgetItems ?? []).map((item) => item.id).join('\0')
        const nextIds = synced.budgetItems.map((item) => item.id).join('\0')
        const planHealed =
          (initialData.treatmentPlan ?? []).length !== synced.treatmentPlan.length
        const budgetHealed = loadedIds !== nextIds
        if (budgetHealed || planHealed) publishFormRef.current(synced)
      }
    } catch {
      const healed = healRehabPlanAndGeneralBudget(base)
      setForm(healed)
      if (
        !disabledRef.current &&
        ((initialData.treatmentPlan ?? []).length !== healed.treatmentPlan.length ||
          (initialData.budgetItems ?? []).length !== healed.budgetItems.length)
      ) {
        publishFormRef.current(healed)
      }
    }

    orthodonticsSyncRef.current = false
    odontogramSyncRef.current = ''
  }, [patientId, initialData, professionalLicense])

  // Sincronizar diagnósticos y hallazgos desde el odontograma
  useEffect(() => {
    if (!odontogram || livingLocked) return

    const syncKey =
      JSON.stringify(odontogram.teeth) +
      JSON.stringify(odontogram.supplementaryFindings) +
      odontogram.updatedAt
    if (odontogramSyncRef.current === syncKey) return
    odontogramSyncRef.current = syncKey

    setForm((prev) => {
      const synced = syncClinicalDataFromOdontogram(prev, odontogram)
      if (
        JSON.stringify(synced.diagnoses) === JSON.stringify(prev.diagnoses) &&
        synced.findings === prev.findings
      ) {
        return prev
      }
      const next = { ...prev, ...synced }
      if (!livingLocked) {
        publishFormRef.current(next)
      }
      return next
    })
  }, [odontogram, livingLocked])

  // Sección 7 unificada: cada fila del plan (diagnóstico, procedimiento o precio)
  // se proyecta a budgetItems. La ortodoncia sigue en su calculadora, sin duplicar la fila.
  useEffect(() => {
    if (livingLocked || disabled) return

    setForm((prev) => {
      const projected = syncTreatmentPlanIntoGeneralBudget(
        prev.treatmentPlan,
        prev.budgetItems,
        prev.budget?.discount ?? 0,
        prev.orthodonticsBudget,
        prev.dentalImplantsBudget,
      )
      const sameLines =
        budgetLinesSignature(projected.budgetItems) === budgetLinesSignature(prev.budgetItems)
      const sameTotals =
        projected.budget.subtotal === prev.budget?.subtotal &&
        projected.budget.total === prev.budget?.total &&
        projected.budget.discount === prev.budget?.discount
      if (sameLines && sameTotals) return prev

      const next = {
        ...prev,
        budgetItems: projected.budgetItems,
        budget: projected.budget,
      }
      if (!disabledRef.current) publishFormRef.current(next)
      return next
    })
  }, [livingLocked, disabled, form.treatmentPlan])

  useEffect(() => {
    if (orthodonticsSyncRef.current) return
    orthodonticsSyncRef.current = true

    setForm((prev) => {
      try {
        const synced = syncClinicalDataFromAnnexes(prev)
        const changed = JSON.stringify(synced) !== JSON.stringify(prev)
        const next = changed ? synced : prev
        const nextIds = next.budgetItems.map((item) => item.id).join('\0')
        if (!disabledRef.current && (changed || loadedBudgetIdsRef.current !== nextIds)) {
          publishFormRef.current(next)
        }
        return next
      } catch {
        return prev
      }
    })
  }, [])

  const update = (patch: Partial<ClinicalRecordFormData>) => {
    setForm((prev) => {
      const merged = {
        ...prev,
        ...patch,
        ...(patch.specializedAnnexes != null
          ? { specializedAnnexes: normalizeSpecializedAnnexes(patch.specializedAnnexes) }
          : {}),
      }
      const next =
        patch.specializedAnnexes != null
          ? syncClinicalDataFromAnnexes(merged)
          : merged
      onChangeRef.current(next)
      return next
    })
  }

  const updateDiagnosis = (code: string, patch: Partial<Cie10Diagnosis>) => {
    const { type, ...rest } = patch
    let diagnoses = type ? setDiagnosisType(form.diagnoses, code, type) : form.diagnoses
    if (Object.keys(rest).length > 0) {
      diagnoses = diagnoses.map((diagnosis) =>
        diagnosis.code === code ? { ...diagnosis, ...rest } : diagnosis,
      )
    }
    const chart = normalizeClinicalDiagnosticChart(form.diagnosticChart)
    const diagnosticChart = rest.anatomicalScope
      ? {
          ...chart,
          entries: chart.entries.filter((entry) => entry.diagnosisCode !== code),
        }
      : undefined
    if (diagnoses === form.diagnoses && !diagnosticChart) return
    update({
      diagnoses,
      ...(diagnosticChart ? { diagnosticChart } : {}),
    })
  }

  const usageConfirmation = (code: string): boolean => {
    const usage = diagnosisRecordUsage(form, code)
    if (usage.length === 0) return true
    const where =
      usage.length === 1
        ? usage[0]
        : usage.length === 2
          ? `${usage[0]} y ${usage[1]}`
          : `${usage.slice(0, -1).join(', ')} y ${usage[usage.length - 1]}`
    return window.confirm(
      `${code} también figura en ${where}. Esas filas conservan el código registrado. ¿Quitar el diagnóstico de esta sección?`,
    )
  }

  const affectedTeeth = useMemo(
    () =>
      [...new Set(form.diagnoses.flatMap((d) => d.affectedTeeth ?? []))].sort((a, b) => a - b),
    [form.diagnoses],
  )

  const odontogramCieDiagnoses = useMemo(
    () => collectOdontogramCieDiagnoses(odontogram),
    [odontogram],
  )

  const importOdontogramDiagnoses = () => {
    const result = importOdontogramCieDiagnoses(form.diagnoses, odontogramCieDiagnoses)
    const currentChart = normalizeClinicalDiagnosticChart(form.diagnosticChart)
    const diagnosticChart = appendUnassignedDiagnosticChartEntries(
      currentChart,
      odontogramCieDiagnoses,
    )
    const chartChanged = diagnosticChart.entries.length !== currentChart.entries.length
    if (result.added > 0 || result.updated > 0 || chartChanged) {
      update({
        diagnoses: result.diagnoses,
        ...(chartChanged ? { diagnosticChart } : {}),
      })
    }
    return { added: result.added, updated: result.updated }
  }

  const budgetLinkedPlanItemIds = useMemo(
    () =>
      form.budgetItems
        .map((item) => item.treatmentPlanItemId)
        .filter((id): id is string => Boolean(id)),
    [form.budgetItems],
  )

  const moveTreatmentPlanItemToBudget = (itemId: string) => {
    const planItem = form.treatmentPlan.find((item) => item.id === itemId)
    if (!planItem) return

    const nextBudgetItems = addTreatmentPlanItemToBudget(planItem, form.budgetItems)
    if (!nextBudgetItems) return

    update({
      budgetItems: nextBudgetItems,
      budget: calcClinicalBudgetSummaryWithTax(
        nextBudgetItems,
        form.budget.discount,
        form.orthodonticsBudget,
        form.dentalImplantsBudget,
      ),
    })
  }

  return (
    <div className="clinical-history-shell clinical-history space-y-6">
      {showClinicalSection(activeSection, 'anamnesis') && (
        <div id="clinical-section-anamnesis">
          <AnamnesisForm
            data={form.anamnesis}
            vitalSigns={form.stomatologicalExam.vitalSigns}
            onChange={(anamnesis: Anamnesis) => update({ anamnesis: normalizeAnamnesis(anamnesis) })}
            disabled={snapshotLocked}
          />
        </div>
      )}

      {showClinicalSection(activeSection, 'examen') && (
        <div id="clinical-section-examen">
          <StomatologicalExamForm
            data={form.stomatologicalExam}
            anamnesis={form.anamnesis}
            showPrecautionAlert={activeSection === 'examen'}
            onChange={(stomatologicalExam: StomatologicalExam) => update({ stomatologicalExam })}
            disabled={snapshotLocked}
          />
        </div>
      )}

      {showClinicalSection(activeSection, 'odontograma') && odontogram && onOdontogramChange && (
        <div id="clinical-section-odontograma" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-slate-800">Odontograma</h3>
            <ClinicalPersistenceBadge cloudSyncStatus={cloudSyncStatus} />
          </div>
          <Odontogram
            data={odontogram}
            onChange={onOdontogramChange}
            disabled={livingLocked || edicionClinicaBloqueada}
          />
        </div>
      )}

      {showClinicalSection(activeSection, 'diagnosticos') && (
        <DiagnosticOdontogramSection
          value={form.diagnosticChart}
          diagnoses={form.diagnoses}
          odontogramCieDiagnoses={odontogramCieDiagnoses}
          onImportOdontogramDiagnoses={importOdontogramDiagnoses}
          onChange={(diagnosticChart) => update({ diagnosticChart })}
          onAssignToTooth={({ code, description, toothId }) => {
            const result = addManualDiagnosis(form.diagnoses, form.diagnosticChart, {
              code,
              description,
              associationValue: `tooth:${toothId}`,
            })
            if (result.status === 'added' || result.status === 'attached') {
              update({ diagnoses: result.diagnoses, diagnosticChart: result.chart })
            }
            return { status: result.status, message: result.message }
          }}
          onAddManualDiagnosis={({ code, description, associationValue, type, certainty }) => {
            const result = addManualDiagnosis(form.diagnoses, form.diagnosticChart, {
              code,
              description,
              associationValue,
              type,
              certainty,
            })
            if (result.status === 'added' || result.status === 'attached') {
              update({ diagnoses: result.diagnoses, diagnosticChart: result.chart })
            }
            return { status: result.status, message: result.message }
          }}
          onDetachTeeth={(toothIds) => {
            const diagnoses = detachTeethFromDiagnoses(
              form.diagnoses,
              toothIds.map((toothId) => Number(toothId)),
            )
            if (diagnoses !== form.diagnoses) update({ diagnoses })
          }}
          onUpdateDiagnosis={updateDiagnosis}
          onRemoveAdditionalDiagnosis={(code, replacementPrincipalCode) => {
            if (!usageConfirmation(code)) return false
            const result = removeDiagnosisFromRecord(
              form.diagnoses,
              form.diagnosticChart,
              code,
              replacementPrincipalCode,
            )
            if (result.status !== 'removed') return false
            update({ diagnoses: result.diagnoses, diagnosticChart: result.chart })
            return true
          }}
          onReassignImportedCie={({ fromCode, toCode, toDescription, toothNumber }) => {
            const chart = normalizeClinicalDiagnosticChart(form.diagnosticChart)
            const diagnoses = reassignImportedDiagnosisCie(form.diagnoses, {
              fromCode,
              toCode,
              toDescription,
              toothNumber,
            })
            const diagnosticChart = reassignDiagnosticChartCie(chart, {
              fromCode,
              toCode,
              toDescription,
              toothId: toothNumber != null ? String(toothNumber) : undefined,
            })
            if (diagnoses === form.diagnoses && diagnosticChart === chart) return
            update({ diagnoses, diagnosticChart })
          }}
          disabled={livingLocked || edicionClinicaBloqueada}
        />
      )}

      {showClinicalSection(activeSection, 'examenes') && patientId && (
          // Res. 1995: adjuntos en cualquier momento; no bloquear por evolución firmada.
          <DiagnosticAidsSection
            patientId={patientId}
            encounterId={encounterId || `patient-${patientId}`}
            disabled={snapshotLocked}
            user={clinicalUser}
          />
      )}

      {showClinicalSection(activeSection, 'anexos') && (
        <div id="clinical-section-anexos">
          <SpecializedAnnexesForm
            data={form.specializedAnnexes}
            onChange={(specializedAnnexes: SpecializedAnnexes) => update({ specializedAnnexes })}
            disabled={livingLocked}
          />
        </div>
      )}

      {showClinicalSection(activeSection, 'tratamiento') && (
        <div id="clinical-section-tratamiento" className="space-y-6">
      <TreatmentPlanForm
        treatmentPlan={form.treatmentPlan}
        treatmentPlanNotes={form.treatmentPlanNotes}
        budgetItems={form.budgetItems}
        diagnoses={form.diagnoses}
        diagnosticChart={form.diagnosticChart}
        affectedTeeth={affectedTeeth}
        specializedAnnexes={form.specializedAnnexes}
        budgetLinkedItemIds={budgetLinkedPlanItemIds}
        disabled={livingLocked}
        onChange={(patch) => {
          const nextPlan = patch.treatmentPlan ?? form.treatmentPlan
          const hadRehab =
            form.treatmentPlan.some((item) => item.source === 'rehabilitation_annex') ||
            nextPlan.some((item) => item.source === 'rehabilitation_annex')
          if (!hadRehab) {
            update(patch)
            return
          }
          // La caja resumida del anexo también alimenta el presupuesto general.
          const synced = syncRehabPlanItemsIntoGeneralBudget(
            nextPlan,
            form.budgetItems,
            form.budget.discount,
            form.orthodonticsBudget,
            form.dentalImplantsBudget,
          )
          const annexes = form.specializedAnnexes
          const rehab = annexes.rehabilitationAesthetics
          update({
            ...patch,
            treatmentPlan: nextPlan,
            budgetItems: synced.budgetItems,
            budget: synced.budget,
            specializedAnnexes: rehab
              ? {
                  ...annexes,
                  rehabilitationAesthetics: {
                    ...rehab,
                    budget: collapseLegacyRehabBudgetVisualLines(rehab.budget),
                  },
                }
              : annexes,
          })
        }}
        onBudgetItemsChange={(budgetItems) => {
          // Huérfanas de presupuesto legado: editar/borrar sin reescribir el plan
          // (inmutabilidad / contentHash) ni fusionar por huella de procedimiento.
          update({
            budgetItems,
            budget: calcBudgetSummary(
              budgetItems,
              form.budget?.discount ?? 0,
              form.orthodonticsBudget,
              form.dentalImplantsBudget,
            ),
          })
        }}
        onMoveToBudget={moveTreatmentPlanItemToBudget}
        cloudSyncStatus={cloudSyncStatus}
        onOrthodonticsAnnexChange={(patch) => {
          const annexes = form.specializedAnnexes
          update({
            specializedAnnexes: {
              ...annexes,
              orthodontics: { ...annexes.orthodontics, ...patch },
            },
          })
        }}
      />

      <BudgetForm
        budgetItems={form.budgetItems}
        orthodonticsBudget={form.orthodonticsBudget}
        dentalImplantsBudget={form.dentalImplantsBudget}
        dentalImplantsAnnex={form.specializedAnnexes.dentalImplants}
        orthodonticsAnnex={form.specializedAnnexes.orthodontics}
        budget={form.budget}
        treatmentPlan={form.treatmentPlan}
        disabled={livingLocked}
        unifiedCompanion
        onChange={(patch) => update(patch)}
        onOrthodonticsAnnexChange={(patch) => {
          const annexes = form.specializedAnnexes
          update({
            specializedAnnexes: {
              ...annexes,
              orthodontics: { ...annexes.orthodontics, ...patch },
            },
          })
        }}
      />

      <TreatmentPlanAuthorizationForm
        data={
          form.treatmentPlanAuthorization ??
          createEmptyTreatmentPlanAuthorization(professionalLicense)
        }
        patientId={patientId}
        patientBirthDate={patientBirthDate}
        tabletContent={buildTreatmentPlanAuthorizationText({
          treatmentPlan: form.treatmentPlan,
          treatmentPlanNotes: form.treatmentPlanNotes,
          budgetItems: form.budgetItems,
          orthodonticsBudget: form.orthodonticsBudget,
          dentalImplantsBudget: form.dentalImplantsBudget,
          budget: form.budget,
        })}
        disabled={livingLocked}
        onChange={(treatmentPlanAuthorization: TreatmentPlanAuthorization) =>
          update({ treatmentPlanAuthorization })
        }
      />
        </div>
      )}

      {showClinicalSection(activeSection, 'plan-pagos') && (
        <div id="clinical-section-plan-pagos">
          <PaymentControlForm
            paymentControlLines={form.paymentControlLines ?? []}
            paymentPlan={form.paymentPlan}
            paymentControl={form.paymentControl}
            orthodonticsPaymentControl={form.orthodonticsPaymentControl}
            orthodonticsBudget={form.orthodonticsBudget}
            dentalImplantsBudget={form.dentalImplantsBudget}
            budgetItems={form.budgetItems}
            treatmentPlan={form.treatmentPlan}
            disabled={snapshotLocked}
            patientId={patientId}
            clinicalRecordId={clinicalRecordId}
            patientName={patientName}
            patientDocument={patientDocument}
            onLinesChange={(paymentControlLines) => update({ paymentControlLines })}
            onPaymentPlanChange={(paymentPlan) => update({ paymentPlan })}
            onChange={(paymentControl) => update({ paymentControl })}
            onOrthodonticsPaymentControlChange={(orthodonticsPaymentControl) =>
              update({ orthodonticsPaymentControl })
            }
          />
        </div>
      )}

      {showClinicalSection(activeSection, 'firma-tratante') && (
        <div id="clinical-section-firma-tratante">
          <TreatingDentistSignatureSection
            patientId={patientId}
            professionalName={professionalName}
            professionalDocument={professionalLicense}
            rethusNumber={clinicalUser?.rethusNumber}
            userEmail={authorEmail}
            canSign={canSignMainHistory && !snapshotLocked && puedeEditarClinica}
            disabled={snapshotLocked}
            savedSignature={savedSignature}
            onSaveProfileSignature={onSaveProfileSignature}
            onRegister={onRegisterMainHistorySignature}
          />
        </div>
      )}

      {showClinicalSection(activeSection, 'consentimiento') && (
        <div id="clinical-section-consentimiento" className="space-y-3">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <ClinicalPersistenceBadge cloudSyncStatus={cloudSyncStatus} />
          </div>
          <InformedConsentForm
            informedConsent={form.informedConsent}
            informedConsents={form.informedConsents ?? []}
            onConsentsChange={(informedConsents) => update({ informedConsents })}
            onImmediatePersist={onConsentImmediatePersist}
            disabled={snapshotLocked}
            patientId={patientId}
            patientBirthDate={patientBirthDate}
            patientName={patientName}
            patientDocument={patientDocument}
            professionalId={authorUserId || clinicalUser?.id || ''}
            professionalName={professionalName}
            professionalDocument={
              professionalLicense || clinicalUser?.documentNumber || ''
            }
            professionalRethus={
              rethusFirma || clinicalUser?.rethusNumber || ''
            }
            savedSignature={savedSignature}
          />
        </div>
      )}

      {showClinicalSection(activeSection, 'evolucion') && (
        <div id="clinical-section-evolucion">
      <EvolutionNotesForm
        notes={form.evolutionNotes}
        onChange={(evolutionNotes: EvolutionNote[]) => update({ evolutionNotes })}
        patientId={patientId}
        paciente={{
          documentType: patientDocumentType,
          documentNumber: patientDocumentNumber,
          birthDate: patientBirthDate,
          gender: patientGender,
          regime: patientRegime,
          municipalityCode: patientMunicipalityCode,
        }}
        pagosPaciente={[
          ...(form.paymentControl ?? []),
          ...(form.orthodonticsPaymentControl ?? []),
        ]}
        parentRecordId={clinicalRecordId != null ? String(clinicalRecordId) : undefined}
        professionalName={professionalName}
        professionalLicense={professionalLicense}
        authorUserId={authorUserId}
        authorEmail={authorEmail}
        rethusFirma={rethusFirma}
        disabled={livingLocked || edicionClinicaBloqueada}
        allowNewNotes
        allowAddendums
      />
        </div>
      )}

      {activeSection === 'all' && exportSection && (
        <div id="clinical-section-exportacion">{exportSection}</div>
      )}
    </div>
  )
}
