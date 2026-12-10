import { useState, useEffect, useCallback, useRef } from 'react'

import { useParams, Link, useLocation, useNavigate, useBlocker } from 'react-router-dom'

import { useLiveQuery } from 'dexie-react-hooks'

import { db } from '@/db/database'
import { useDentalEmrDbEpoch } from '@/hooks/useDentalEmrDbEpoch'

import {

  ClinicalHistoryForm,

  ClinicalRecordList,

  ClinicalSignatureStatus,

  PatientIdentificationSummary,

  RapidValuationForm,

  ExternalHistoryRdaPanel,

  MissingFieldsAlert,

  createEmptyClinicalForm,

} from '@/components/clinical'

import { HistoriaCreadaEn } from '@/components/clinical/HistoriaCreadaEn'
import { toStoredInternationalPhone } from '@/utils/phoneInternational'

import type { PatientFormData } from '@/types/patient'
import {
  KIOSK_SIGNATURE_APPLIED_EVENT,
  type KioskSignatureAppliedDetail,
} from '@/services/kioskSignatureApply'
import { createEmptyTreatmentPlanAuthorization } from '@/types/treatmentPlanAuthorization'
import {
  DEFAULT_PATIENT_PHASE,
  isCompletedPatient,
  isValuatedOnlyPatient,
} from '@/types/patient'
import type { ValuationConsentMetadata } from '@/types/valuationConsent'

import {
  normalizeClinicalDiagnosticChart,
} from '@/types/clinicalDiagnosticChart'

import type { OdontogramData } from '@/types/odontogram'

import type { ClinicalRecordFormData, ClinicalRecord } from '@/types/clinicalRecord'

import { createDefaultOdontogram, ensureOdontogramTeeth } from '@/types/odontogram'

import { ALL_TEETH_NUMBERS, ALL_DECIDUOUS_TEETH } from '@/constants/dental'
import {
  CLINICAL_HISTORY_PAGE_TITLE_CLASS,
  CLINICAL_HISTORY_SECTION_NUMBERS,
  CLINICAL_SECTION_TITLE_CLASS,
  clinicalSectionTitle,
} from '@/constants/clinicalHistorySections'

import {

  computeContentHash,

  serializeForHash,

  getPatientByRouteId,

  getOdontogramByPatientRouteId,

  toDexiePrimaryKey,

  toPatientForeignKey,

  validateClinicalRecordDraft,
} from '@/utils'
import { getFirstBlockingClinicalBudgetIssue } from '@/utils/clinicalRipsValidation'
import {
  esMenorDeEdad,
  guardianAuthorizationComplete,
} from '@/utils/patientMinorAge'
import { getNormalizedConsents } from '@/utils/consentHelpers'
import type { SignedConsentRecord } from '@/types/consent'
import { sortEvolutionNotesChronologically, verifyClinicalRecordIntegrity } from '@/utils/recordIntegrity'
import {
  ensureEvolutionNoteOutboxCreate,
  finalizeEvolutionNote,
} from '@/services/evolutionNoteService'
import { reportarAtencionCerradaAlMuv } from '@/services/finalizarConsultaMuv'
import { corregirFechasSesionClinica, isEvolutionNoteImmutable } from '@/types/evolutionNote'
import { validateEvolutionNote } from '@/utils/evolutionNoteValidation'
import { evaluateEvolutionRipsShield } from '@/utils/ripsShieldValidation'
import type { RipsShieldMismatch } from '@/types/consultationCheckout'
import { RipsShieldModal } from '@/components/rips/RipsShieldModal'
import {
  clearPatientClinicalDraft,
  getPatientClinicalDraft,
  persistCorrectedEvolutionSessionClocks,
  persistRecoveredEvolutionNoteIds,
  pickLivingDraftForm,
  reconcilePatientDraftKeys,
  resolveCanonicalDraftPatientId,
  savePatientClinicalDraft,
  savePatientValuationDraft,
} from '@/utils/patientClinicalDraft'
import {
  clearEmergencyClinicalDraft,
  emergencyDraftIsNewerThanDexie,
  readEmergencyClinicalDraft,
} from '@/utils/clinicalEmergencyDraft'
import { clinicalDocumentRichness, clinicalFormHasContent } from '../../shared/clinicalRecordGuard.js'
import { mergeKioskIntakeIntoClinicalForm } from '../../shared/kioskIntakeBridge.js'
import { promoteValuatedToFullHistory } from '@/utils/promoteValuatedToFullHistory'
import { shouldAdoptIncomingValuation } from '../../shared/patientIdentity.js'
import { computeClinicalFormHash } from '../../shared/clinicalFormHash.js'
import { preferGeneralBudgetSections } from '../../shared/clinicalBudgetMerge.js'
import { mergeClinicalPaymentSections } from '../../shared/paymentControlMerge.js'
import {
  mergeLivingChart,
  odontogramAfterPersist,
  pickOdontogram,
  pickOdontogramFromCandidates,
} from '@/utils/odontogramPersistence'
import { normalizeSpecializedAnnexes } from '@/types/specializedAnnexes'
import { upsertPatientOdontogram } from '@/utils/patientId'
import { validateAcceptTreatment } from '@/utils/patientPhase'
import {
  buildValuationConsentMetadata,
  recordValuationConsentAudit,
} from '@/utils/valuationConsent'
import {
  clinicalRecordToFormData,
  getLatestClinicalRecord,
  getLatestSignedClinicalRecord,
  normalizeClinicalRecordForExport,
} from '@/utils/clinicalRecordSnapshot'
import { ErrorBoundary } from '@/components/common/ErrorBoundary'
import { RipsExportForm } from '@/components/rips'
import { guardarCuvEnNotas } from '@/services/ripsCuvNotaStore'
import { idsNotaDeFuentes } from '@/utils/ripsCuvNota'
import { FhirExportForm } from '@/components/fhir'
import { ClinicalHistoryExportPanel } from '@/components/portability'
import { InvoiceLedgerPanel } from '@/components/invoices/InvoiceLedgerPanel'
import { ClinicalRecordAddendumPanel } from '@/components/clinical/ClinicalRecordAddendumPanel'
import { SignatureAuditTrail } from '@/components/clinical/SignatureAuditTrail'
import { SignConfirmationModal } from '@/components/signature/SignConfirmationModal'
import { useAuth } from '@/contexts/AuthContext'
import { useAudit } from '@/hooks/useAudit'
import { normalizeClinicalRecordPayments } from '@/services/paymentInvoiceService'
import { useClinicalVoiceRegistry } from '@/hooks/useClinicalVoiceRegistry'
import {
  clinicalPersistenceState,
  useClinicalAutoSave,
} from '@/hooks/useClinicalAutoSave'
import { ClinicalPersistenceBadge } from '@/components/clinical/ClinicalPersistenceBadge'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import { fetchPatientChartV2, subscribeEmrV2PatientUpdated } from '@/services/emrV2Client'
import { localDraftBlocksRemoteOverwrite } from '../../shared/clinicalRevision.js'
import { VoiceClinicalAssistant, type ClinicalVoiceContext } from '@/components/voice'
import { confirmUserPassword } from '@/services/authService'
import { createDigitalSignature } from '@/services/signatureService'
import { registerTreatingDentistSignature } from '@/services/treatingDentistSignatureService'
import type { SignatureCaptureResult } from '@/types/signature'
import { ensureProfessionalDocument } from '@/services/professionalDocumentMemory'
import { getProfessionalSignBlocker } from '@/utils/professionalSignGate'
import type { ClinicalHistoryExportFormat } from '@/types/portability'
import { EXPORT_FORMAT_LABELS } from '@/types/portability'



type ViewMode = 'edit' | 'view-record'

type ClinicalNavSection = {
  id: string
  label: string
  row?: 1 | 2
}

function validatePatientForm(form: PatientFormData): string | null {
  if (!form.documentNumber.trim()) return 'El número de documento es obligatorio.'
  if (!form.firstName.trim()) return 'Los nombres son obligatorios.'
  if (!form.lastName.trim()) return 'Los apellidos son obligatorios.'
  if (!form.birthDate) return 'La fecha de nacimiento es obligatoria.'
  if (!form.phone.trim()) return 'El teléfono es obligatorio.'
  return null
}

function patientToFormData(patient: NonNullable<Awaited<ReturnType<typeof getPatientByRouteId>>>): PatientFormData {
  const {
    id: _id,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...formData
  } = patient
  return formData
}

export function PatientDetailPage() {

  const { id } = useParams<{ id: string }>()
  const location = useLocation()
  const navigate = useNavigate()
  const draftClinicalData = (location.state as { draftClinicalData?: ClinicalRecordFormData } | null)
    ?.draftClinicalData
  const { epoch: dentalDbEpoch, dbName: dentalDbName } = useDentalEmrDbEpoch()
  const { user, can, applySessionUser, isLoading: authLoading } = useAuth()

  const patientQuery = useLiveQuery(async () => {

    if (!id) return null
    // Evitar resolver contra el cubo boot `unknown-clinic` antes de auth.
    if (authLoading) return undefined

    return getPatientByRouteId(id)

  }, [id, dentalDbEpoch, dentalDbName, authLoading])
  const { audit } = useAudit()
  const canViewClinical = can('clinical.read')

  const [odontogram, setOdontogram] = useState<OdontogramData | null>(null)

  const [clinicalData, setClinicalData] = useState<ClinicalRecordFormData | null>(null)

  const [isLocked, setIsLocked] = useState(false)

  const [saving, setSaving] = useState(false)

  const [message, setMessage] = useState('')
  const [hydrationHash, setHydrationHash] = useState<string | null>(null)
  const [workingOffline, setWorkingOffline] = useState(false)
  const [versionConflict, setVersionConflict] = useState<{
    section: string
    serverVersion: number
    message: string
  } | null>(null)
  const isOnline = useOnlineStatus()

  const [viewMode, setViewMode] = useState<ViewMode>('edit')

  const [viewingRecord, setViewingRecord] = useState<ClinicalRecord | null>(null)

  const [integrityStatus, setIntegrityStatus] = useState<{
    valid: boolean
    computedHash: string
  } | null>(null)

  const [showSignConfirm, setShowSignConfirm] = useState(false)
  const [ripsShieldMismatches, setRipsShieldMismatches] = useState<RipsShieldMismatch[]>([])
  const [missingFieldErrors, setMissingFieldErrors] = useState<string[]>([])

  const [activeSection, setActiveSection] = useState<string>('all')

  const [patientForm, setPatientForm] = useState<PatientFormData | null>(null)
  /** Dexie miss: intenta ficha server-first antes de mostrar «no encontrado». */
  const [remotePatientLookup, setRemotePatientLookup] = useState<
    'idle' | 'loading' | 'miss'
  >('idle')
  const [recoveredPatient, setRecoveredPatient] = useState<
    NonNullable<Awaited<ReturnType<typeof getPatientByRouteId>>> | null
  >(null)
  const remotePatientLookupRef = useRef<string | null>(null)

  useEffect(() => {
    setRecoveredPatient(null)
    remotePatientLookupRef.current = null
    setRemotePatientLookup('idle')
  }, [id])

  useEffect(() => {
    if (!id) return
    if (patientQuery === undefined) return
    if (patientQuery) {
      setRemotePatientLookup('idle')
      setRecoveredPatient(null)
      remotePatientLookupRef.current = null
      return
    }
    // patientQuery === null
    if (remotePatientLookupRef.current === id) return
    remotePatientLookupRef.current = id
    setRemotePatientLookup('loading')
    let alive = true
    void (async () => {
      try {
        const { pullPatientChartOnDemand } = await import('@/services/clinicalSyncService')
        await pullPatientChartOnDemand(id, { localId: id })
        const again = await getPatientByRouteId(id)
        if (!alive) return
        if (again) {
          setRecoveredPatient(again)
          setRemotePatientLookup('idle')
          if (again.syncId && String(again.syncId) !== id) {
            navigate(`/pacientes/${encodeURIComponent(String(again.syncId))}`, {
              replace: true,
              state: location.state,
            })
          }
          return
        }
        setRemotePatientLookup('miss')
      } catch {
        if (alive) setRemotePatientLookup('miss')
      }
    })()
    return () => {
      alive = false
    }
  }, [id, patientQuery, navigate, location.state])

  const patient =
    patientQuery === undefined ? undefined : patientQuery ?? recoveredPatient

  useEffect(() => {
    const onApplied = (event: Event) => {
      const detail = (event as CustomEvent<KioskSignatureAppliedDetail>).detail
      if (!detail || !id) return
      const samePatient =
        detail.patientId === id ||
        detail.patientId === String(patient?.id ?? '') ||
        (patient?.syncId != null && detail.patientId === patient.syncId)
      if (!samePatient) return

      if (detail.documentType === 'PLAN') {
        setClinicalData((prev) => {
          if (!prev) return prev
          const current =
            prev.treatmentPlanAuthorization ?? createEmptyTreatmentPlanAuthorization()
          const professionalReady = Boolean(current.professionalSignatureDataUrl?.trim())
          return {
            ...prev,
            treatmentPlanAuthorization: {
              ...current,
              patientSignatureDataUrl: detail.signatureBase64,
              ...(detail.signatureMeta ? { patientSignatureMeta: detail.signatureMeta } : {}),
              textAccepted: true,
              ...(professionalReady
                ? { signedAt: current.signedAt?.trim() || detail.signedAt }
                : {}),
              ...(detail.signerIsGuardian
                ? {
                    guardianName: detail.signerName,
                    guardianDocument: detail.signerDocument,
                  }
                : {}),
            },
          }
        })
        return
      }

      if (detail.documentType === 'INTAKE') {
        setPatientForm((prev) =>
          prev
            ? {
                ...prev,
                kioskIntakeSignature: {
                  patientSignatureDataUrl: detail.signatureBase64,
                  signedAt: detail.signedAt,
                  signerName: detail.signerName,
                  signerDocument: detail.signerDocument,
                  signerIsGuardian: detail.signerIsGuardian,
                  ipAddress: detail.ipAddress || undefined,
                  kioskDeviceId: detail.kioskDeviceId || undefined,
                },
              }
            : prev,
        )
        return
      }

      // CONSENT: preferir el borrador individual activo (documentId …:consentId).
      setClinicalData((prev) => {
        if (!prev) return prev
        const documentId = String(detail.documentId || '')
        const consentId = documentId.includes(':')
          ? documentId.slice(documentId.indexOf(':') + 1)
          : ''
        const list = Array.isArray(prev.informedConsents) ? [...prev.informedConsents] : []
        const index = list.findIndex(
          (item) =>
            item.id === consentId && item.status === 'draft' && !item.isLegacyUnified,
        )
        if (index >= 0) {
          const current = list[index]
          list[index] = {
            ...current,
            patientSignatureDataUrl: detail.signatureBase64,
            textAccepted: true,
            signerRole: detail.signerIsGuardian ? 'guardian' : current.signerRole,
            ...(detail.signerIsGuardian
              ? {
                  guardianName: detail.signerName || current.guardianName,
                  guardianDocument: detail.signerDocument || current.guardianDocument,
                }
              : {}),
          }
          return { ...prev, informedConsents: list }
        }
        return {
          ...prev,
          informedConsent: {
            ...prev.informedConsent,
            patientSignatureDataUrl: detail.signatureBase64,
            ...(detail.signatureMeta ? { patientSignatureMeta: detail.signatureMeta } : {}),
            textAccepted: true,
            signedAt: detail.signedAt,
            kioskDeviceId: detail.kioskDeviceId || undefined,
            signatureIp: detail.ipAddress || undefined,
            ...(detail.signerIsGuardian
              ? {
                  guardianName: detail.signerName,
                  guardianDocument: detail.signerDocument,
                }
              : {}),
          },
        }
      })
    }

    window.addEventListener(KIOSK_SIGNATURE_APPLIED_EVENT, onApplied)
    return () => window.removeEventListener(KIOSK_SIGNATURE_APPLIED_EVENT, onApplied)
  }, [id, patient?.id, patient?.syncId])

  const [consentAccepted, setConsentAccepted] = useState(false)

  const [consentMetadata, setConsentMetadata] = useState<ValuationConsentMetadata | null>(null)

  const [budgetAccepted, setBudgetAccepted] = useState(false)

  const viewedPatientRef = useRef<string | null>(null)
  const clinicalInitForPatientRef = useRef<string | null>(null)
  const valuationDraftRecoveryRef = useRef<string | null>(null)
  const skipPatientIdentificationAutoSaveRef = useRef(true)

  const clinicalVoiceContext: ClinicalVoiceContext =
    activeSection === 'examen'
      ? 'examen'
      : activeSection === 'odontograma'
        ? 'odontograma'
        : activeSection === 'diagnosticos'
          ? 'diagnosticos'
          : 'general'

  const showClinicalVoiceAssistant =
    activeSection === 'all' ||
    activeSection === 'examen' ||
    activeSection === 'odontograma' ||
    activeSection === 'diagnosticos'

  useEffect(() => {
    setClinicalData(null)
    setIsLocked(false)
    setViewMode('edit')
    setViewingRecord(null)
    setIntegrityStatus(null)
    setMessage('')
    setMissingFieldErrors([])
    viewedPatientRef.current = null
    clinicalInitForPatientRef.current = null
    valuationDraftRecoveryRef.current = null
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [id])

  useEffect(() => {
    setActiveSection(canViewClinical ? 'all' : 'identificacion')
  }, [id, canViewClinical])

  const resetHistoryView = Boolean(
    (location.state as { resetHistoryView?: boolean } | null)?.resetHistoryView,
  )

  const ripsFocus = location.state as { ripsSection?: string; evolutionId?: string } | null
  const scrolledRipsNote = useRef<string | null>(null)

  useEffect(() => {
    if (!resetHistoryView || !canViewClinical) return
    setActiveSection('all')
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [resetHistoryView, canViewClinical, location.key])

  useEffect(() => {
    if (ripsFocus?.ripsSection !== 'evolucion' || !canViewClinical) return
    setActiveSection('evolucion')
  }, [ripsFocus?.ripsSection, ripsFocus?.evolutionId, canViewClinical, location.key])

  useEffect(() => {
    const noteId = ripsFocus?.evolutionId
    if (activeSection !== 'evolucion' || !noteId || scrolledRipsNote.current === noteId) return
    const timer = window.setTimeout(() => {
      const node = document.getElementById(`evo-evolution-note-${noteId}`)
      if (!node) return
      scrolledRipsNote.current = noteId
      node.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [activeSection, ripsFocus?.evolutionId, clinicalData])

  useEffect(() => {
    if (activeSection === 'all') {
      window.scrollTo({ top: 0, behavior: 'smooth' })
      return
    }

    const timer = window.setTimeout(() => {
      document.getElementById(`clinical-section-${activeSection}`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      })
    }, 50)

    return () => window.clearTimeout(timer)
  }, [activeSection])



  const professionalName = user ? `${user.firstName} ${user.lastName}` : ''

  const professionalLicense = user?.documentNumber ?? ''

  const savedProfileUserId = String(user?.id ?? '').trim()
  const savedProfile = useLiveQuery(
    () => (savedProfileUserId ? db.users.get(savedProfileUserId) : undefined),
    [savedProfileUserId],
  )
  const savedSignature: SignatureCaptureResult | null =
    savedProfile?.savedSignatureDataUrl && savedProfile.savedSignatureMeta
      ? {
          dataUrl: savedProfile.savedSignatureDataUrl,
          metadata: savedProfile.savedSignatureMeta,
        }
      : null

  const patientForeignKey = id ? toPatientForeignKey(id) : ''

  useEffect(() => {
    if (!patient) return
    void reconcilePatientDraftKeys({
      id: patient.id,
      syncId: patient.syncId,
      documentNumber: patient.documentNumber,
    }).catch(() => undefined)
  }, [patient?.id, patient?.syncId, patient?.documentNumber])

  const clinicalEncounterId = viewingRecord?.id
    ? String(viewingRecord.id)
    : `draft-${patientForeignKey}`

  const isValuationOnly = patient ? isValuatedOnlyPatient(patient) : false
  const isTreatmentCompleted = patient ? isCompletedPatient(patient) : false

  const isArchiveView = viewMode === 'view-record'

  const livingChartLocked = false

  const showRapidValuation =
    isValuationOnly &&
    !isTreatmentCompleted &&
    viewMode === 'edit' &&
    canViewClinical &&
    Boolean(clinicalData)

  useEffect(() => {
    if (!patient) {
      setPatientForm(null)
      skipPatientIdentificationAutoSaveRef.current = true
      return
    }
    skipPatientIdentificationAutoSaveRef.current = true
    setPatientForm(patientToFormData(patient))
  }, [patient?.id])

  useEffect(() => {
    const metadata = patient?.valuationConsent ?? clinicalData?.valuationConsent ?? null
    setConsentMetadata(metadata)
    setConsentAccepted(Boolean(metadata?.consentimientoValoracionAceptado))
    setBudgetAccepted(Boolean(metadata?.consentimientoValoracionAceptado))
  }, [patient?.valuationConsent, clinicalData?.valuationConsent])

  useClinicalVoiceRegistry(
    odontogram,
    setOdontogram,
    clinicalData,
    setClinicalData,
    livingChartLocked,
  )

  const {
    lastSavedAt: clinicalAutoSavedAt,
    saving: clinicalAutoSaving,
    saveStatus: clinicalSaveStatus,
    cloudSyncStatus: clinicalCloudSyncStatus,
    saveError: clinicalSaveError,
    serverVersion: clinicalServerVersion,
    markHydratedHash,
    seedServerVersion,
    flushNowAndWait,
  } = useClinicalAutoSave({
    patientRouteId: patient?.syncId || id,
    clinicalData,
    odontogram,
    enabled: Boolean(id) && Boolean(clinicalData) && !isArchiveView,
    valuationOnly: isValuationOnly,
    hydrationHash,
    onOdontogramPersisted: (persisted) => {
      setOdontogram((prev) => odontogramAfterPersist(prev, persisted))
    },
    onSaveError: (reason) => {
      setMessage(`No se pudo guardar la historia clínica: ${reason}`)
    },
    onVersionConflict: ({ section, serverVersion }) => {
      setVersionConflict({
        section,
        serverVersion,
        message: `Conflicto HTTP 409: la sección «${section}» ya está en la revisión ${serverVersion} en el servidor. Elija recargar la ficha o conservar su edición local pendiente.`,
      })
    },
  })

  const persistenceState = clinicalPersistenceState(clinicalCloudSyncStatus)
  const blockLeave =
    !isArchiveView &&
    (persistenceState === 'pending_sync' || persistenceState === 'error')
  const navigationBlocker = useBlocker(blockLeave)
  const [leaveModalOpen, setLeaveModalOpen] = useState(false)

  useEffect(() => {
    if (navigationBlocker.state === 'blocked') {
      setLeaveModalOpen(true)
    }
  }, [navigationBlocker.state])

  useEffect(() => {
    setWorkingOffline(!isOnline)
  }, [isOnline])

  const clinicalAutoSaveLabel =
    clinicalSaveStatus === 'error'
      ? `Error al guardar${clinicalSaveError ? `: ${clinicalSaveError}` : ''}`
      : clinicalAutoSaving
        ? 'Guardando en servidor…'
        : clinicalServerVersion
          ? `Guardado en servidor · v${clinicalServerVersion}`
          : clinicalAutoSavedAt
            ? `Guardado automáticamente ${new Date(clinicalAutoSavedAt).toLocaleTimeString('es-CO', {
                hour: '2-digit',
                minute: '2-digit',
              })}`
            : null

  // /pacientes/1407 → normaliza a patient.syncId (UUID canónico).
  useEffect(() => {
    if (!id || !patient?.syncId) return
    const syncId = String(patient.syncId).trim()
    if (!syncId || syncId === id) return
    const isLegacyLocal =
      /^\d+$/.test(id) ||
      id === String(patient.id) ||
      id === String(patient.documentNumber || '')
    if (!isLegacyLocal) return
    void reconcilePatientDraftKeys({
      id: patient.id,
      syncId,
      documentNumber: patient.documentNumber,
    })
    navigate(`/pacientes/${encodeURIComponent(syncId)}`, {
      replace: true,
      state: location.state,
    })
  }, [id, patient?.syncId, patient?.id, patient?.documentNumber, navigate, location.state])

  // Tiempo real: otro usuario/pestaña actualizó este paciente en /api/v2/.
  useEffect(() => {
    const syncId = String(patient?.syncId || '').trim()
    if (!syncId) return
    return subscribeEmrV2PatientUpdated((event) => {
      if (event.patientSyncId !== syncId) return
      void fetchPatientChartV2(syncId).then(async (result) => {
        if (!result.ok) return
        try {
          const draft = await getPatientClinicalDraft(syncId)
          if (draft && localDraftBlocksRemoteOverwrite(draft, null)) {
            setMessage(
              'Hay cambios locales pendientes: no se sobrescribió con la versión remota. Guarde o sincronice antes de recargar.',
            )
            return
          }
          setMessage('Actualizado en tiempo real')
          if (result.chart?.clinicalBase?.version != null) {
            seedServerVersion(Number(result.chart.clinicalBase.version))
          }
          const living = pickLivingDraftForm(draft?.clinicalDraft, draft?.valuationDraft)
          if (living) {
            setClinicalData((prev) =>
              prev
                ? {
                    ...prev,
                    ...living,
                    diagnosticChart: normalizeClinicalDiagnosticChart(living.diagnosticChart),
                    specializedAnnexes: normalizeSpecializedAnnexes(
                      living.specializedAnnexes ?? prev.specializedAnnexes,
                    ),
                  }
                : living,
            )
            const hash = computeClinicalFormHash(living)
            setHydrationHash(hash)
            markHydratedHash(hash)
          }
        } catch {
          /* keep current form */
        }
      })
    })
  }, [patient?.syncId, markHydratedHash])



  useEffect(() => {
    if (!id || patient === undefined || patient === null) return
    let cancelled = false

    async function loadOdontogram() {
      const draft = await getPatientClinicalDraft(patientForeignKey)
      const stored = await getOdontogramByPatientRouteId(id)
      const signed = await getLatestSignedClinicalRecord(patientForeignKey)
      const latest =
        !signed && patient?.treatmentCompleted
          ? await getLatestClinicalRecord(patientForeignKey)
          : null
      if (cancelled) return

      const picked = pickOdontogramFromCandidates([
        stored,
        draft?.odontogramDraft,
        signed?.odontogramSnapshot,
        latest?.odontogramSnapshot,
      ])
      const ready = picked
        ? ensureOdontogramTeeth({
            ...picked,
            dentitionType: picked.dentitionType ?? 'permanente',
            isInitialState: picked.isInitialState ?? true,
          })
        : null

      setOdontogram((prev) => {
        if (ready) return pickOdontogram(prev, ready) ?? ready
        if (prev && (prev.teeth?.length ?? 0) > 0) return prev
        return createDefaultOdontogram(
          patientForeignKey,
          [...ALL_TEETH_NUMBERS, ...ALL_DECIDUOUS_TEETH],
          'mixta',
        )
      })
    }

    void loadOdontogram()

    return () => {
      cancelled = true
    }
  }, [id, patientForeignKey, patient?.id, patient?.treatmentCompleted])

  // Abonos legales: al volver el foco o tras un pull, unir pagos de IndexedDB
  // al formulario abierto para que dos terminales no muestren saldos distintos.
  useEffect(() => {
    if (!patientForeignKey || !clinicalData || isArchiveView) return

    let cancelled = false

    const pullPaymentsIntoForm = async () => {
      try {
        const draft = await getPatientClinicalDraft(patientForeignKey)
        const living = pickLivingDraftForm(draft?.clinicalDraft, draft?.valuationDraft)
        if (!living || cancelled) return
        setClinicalData((prev) => {
          if (!prev) return prev
          const mergedPayments = mergeClinicalPaymentSections(prev, living)
          const mergedBudget = preferGeneralBudgetSections(prev, living)
          const prevKey = JSON.stringify({
            p: prev.paymentControl,
            o: prev.orthodonticsPaymentControl,
            l: prev.paymentControlLines,
            b: prev.budgetItems,
            bt: prev.budget,
          })
          const nextKey = JSON.stringify({
            p: mergedPayments.paymentControl,
            o: mergedPayments.orthodonticsPaymentControl,
            l: mergedPayments.paymentControlLines,
            b: mergedBudget.budgetItems,
            bt: mergedBudget.budget,
          })
          if (prevKey === nextKey) return prev
          return { ...prev, ...mergedPayments, ...mergedBudget }
        })
      } catch {
        // Pull opcional: el próximo autoguardado igual une por id.
      }
    }

    const onFocus = () => {
      void pullPaymentsIntoForm()
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void pullPaymentsIntoForm()
    }

    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    const interval = window.setInterval(() => {
      void pullPaymentsIntoForm()
    }, 4_000)

    return () => {
      cancelled = true
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
      window.clearInterval(interval)
    }
  }, [patientForeignKey, Boolean(clinicalData), isArchiveView])

  useEffect(() => {
    if (!patient || !id) return
    if (viewedPatientRef.current === id) return
    viewedPatientRef.current = id
    audit({
      action: 'VIEW_PATIENT',
      resourceType: 'patient',
      resourceId: id,
      details: `${patient.documentType} ${patient.documentNumber} — ${patient.firstName} ${patient.lastName}`,
    })
  }, [patient?.id, id, audit])

  const patientRef = useRef(patient)
  patientRef.current = patient

  useEffect(() => {
    if (!id) return
    // No depender de patient?.id: al resolver useLiveQuery cancelaba la hidratación
    // y el guard impedía reintentarla → historia de valoración en blanco.

    let cancelled = false
    let applied = false
    const foreignKey = patientForeignKey || toPatientForeignKey(id)
    const emptyForm = createEmptyClinicalForm(professionalLicense, professionalLicense)
    const shellForm: ClinicalRecordFormData = {
      ...emptyForm,
      ...(draftClinicalData ?? {}),
      diagnosticChart: normalizeClinicalDiagnosticChart(draftClinicalData?.diagnosticChart),
      specializedAnnexes: normalizeSpecializedAnnexes(
        draftClinicalData?.specializedAnnexes ?? emptyForm.specializedAnnexes,
      ),
    }

    // Offline-first: libera "Cargando historia clínica..." en el mismo tick.
    // Marca el shell como "ya persistido" para no autosave vacío sobre Dexie.
    const shellHash = computeClinicalFormHash(shellForm)
    setHydrationHash(shellHash)
    markHydratedHash(shellHash)
    setClinicalData(shellForm)
    clinicalInitForPatientRef.current = id

    const dexieTimeoutMs = 2_500

    function withDexieTimeout<T>(promise: Promise<T>, label: string): Promise<T | null> {
      return new Promise((resolve) => {
        const timer = window.setTimeout(() => {
          console.warn(`[PatientDetail] ${label} superó ${dexieTimeoutMs}ms; se usa formulario base.`)
          resolve(null)
        }, dexieTimeoutMs)
        promise.then(
          (value) => {
            window.clearTimeout(timer)
            resolve(value)
          },
          () => {
            window.clearTimeout(timer)
            resolve(null)
          },
        )
      })
    }

    async function hydrateFromDexie(options?: { quiet?: boolean }) {
      const currentPatient = patientRef.current
      if (currentPatient) {
        try {
          await reconcilePatientDraftKeys({
            id: currentPatient.id,
            syncId: currentPatient.syncId,
            documentNumber: currentPatient.documentNumber,
          })
        } catch {
          /* la ficha se lee igual con los alias que queden */
        }
      }
      let base: ClinicalRecordFormData = { ...shellForm }
      let loadedWithWarning = false
      let signedRecord: ClinicalRecord | null = null
      let loadedAgendaNotes = false
      let loadedDraft = false

      try {
        if (foreignKey && !draftClinicalData) {
          signedRecord = await withDexieTimeout(
            getLatestSignedClinicalRecord(foreignKey),
            'getLatestSignedClinicalRecord',
          )
          if (!signedRecord && currentPatient?.treatmentCompleted) {
            signedRecord = await withDexieTimeout(
              getLatestClinicalRecord(foreignKey),
              'getLatestClinicalRecord',
            )
          }
          if (signedRecord) {
            try {
              base = clinicalRecordToFormData(
                normalizeClinicalRecordForExport(signedRecord),
                professionalLicense,
              )
            } catch {
              loadedWithWarning = true
              if (!options?.quiet) {
                setMessage(
                  'La historia guardada tiene un formato antiguo. Se muestra la estructura base.',
                )
              }
            }
          }
        }

        if (currentPatient?.valuationConsent && !base.valuationConsent) {
          base.valuationConsent = currentPatient.valuationConsent
        }

        if (foreignKey) {
          try {
            // Rescate síncrono pagehide/beforeunload → localStorage → Dexie.
            try {
              const { canonicalId, patientSyncId, aliases } =
                await resolveCanonicalDraftPatientId(foreignKey)
              const emergency =
                readEmergencyClinicalDraft(canonicalId) ||
                (patientSyncId !== canonicalId
                  ? readEmergencyClinicalDraft(patientSyncId)
                  : null)
              const localDraft = await getPatientClinicalDraft(foreignKey)
              if (emergency && emergencyDraftIsNewerThanDexie(emergency, localDraft)) {
                const restored = emergency.valuationOnly
                  ? await savePatientValuationDraft(foreignKey, emergency.clinicalData, {
                      source: 'emergency_recovery',
                    })
                  : await savePatientClinicalDraft(
                      foreignKey,
                      emergency.clinicalData,
                      emergency.odontogram ?? null,
                      { source: 'emergency_recovery' },
                    )
                if (restored.ok) {
                  clearEmergencyClinicalDraft(canonicalId, aliases)
                  if (!options?.quiet) {
                    setMessage(
                      'Se recuperó un borrador de emergencia no confirmado al cerrar la ficha.',
                    )
                  }
                }
              }
            } catch {
              // Rescate opcional.
            }

            let draft = await withDexieTimeout(
              getPatientClinicalDraft(foreignKey),
              'getPatientClinicalDraft',
            )
            let living = pickLivingDraftForm(draft?.clinicalDraft, draft?.valuationDraft)

            // Network-first: con red, consultar PostgreSQL antes de habilitar edición.
            // Sin red → Dexie + banner. Borrador local pending/error no se pisa.
            const browserOnline =
              typeof navigator === 'undefined' ? true : navigator.onLine !== false
            if (!browserOnline) {
              if (!options?.quiet) setWorkingOffline(true)
            } else if (!draftClinicalData && currentPatient?.syncId) {
              const localBlocks =
                Boolean(draft) && localDraftBlocksRemoteOverwrite(draft, null)
              try {
                if (!options?.quiet) setWorkingOffline(false)
                if (!localBlocks) {
                  const v2 = await fetchPatientChartV2(currentPatient.syncId)
                  if (v2.ok) {
                    if (v2.chart?.clinicalBase?.version != null) {
                      seedServerVersion(Number(v2.chart.clinicalBase.version))
                    }
                    draft =
                      (await getPatientClinicalDraft(currentPatient.syncId || foreignKey)) ?? draft
                    living = pickLivingDraftForm(draft?.clinicalDraft, draft?.valuationDraft)
                  } else {
                    const { pullPatientChartOnDemand } = await import(
                      '@/services/clinicalSyncService'
                    )
                    const remote = await pullPatientChartOnDemand(
                      currentPatient.syncId || String(currentPatient.id ?? foreignKey),
                      {
                        localId: currentPatient.id ?? foreignKey,
                        documentNumber: currentPatient.documentNumber,
                      },
                    )
                    if (remote) {
                      draft = (await getPatientClinicalDraft(foreignKey)) ?? draft
                      living = pickLivingDraftForm(draft?.clinicalDraft, draft?.valuationDraft)
                    } else if (v2.status === 0) {
                      if (!options?.quiet) setWorkingOffline(true)
                    }
                  }
                }
                if (!signedRecord) {
                  signedRecord = await getLatestSignedClinicalRecord(foreignKey)
                  if (signedRecord) {
                    try {
                      base = clinicalRecordToFormData(
                        normalizeClinicalRecordForExport(signedRecord),
                        professionalLicense,
                      )
                    } catch {
                      loadedWithWarning = true
                    }
                  }
                }
              } catch {
                if (!options?.quiet) setWorkingOffline(true)
              }
            }

            if (draft && living && !draftClinicalData) {
              // Ficha viva = fuente de verdad editable. signedRecord.updatedAt (RIPS/admin)
              // jamás descarta secciones del draft con contenido.
              base = mergeLivingChart(
                base,
                {
                  ...living,
                  diagnosticChart: normalizeClinicalDiagnosticChart(living.diagnosticChart),
                },
                true,
              )
              base = {
                ...base,
                specializedAnnexes: normalizeSpecializedAnnexes(base.specializedAnnexes),
              }
              loadedDraft = clinicalFormHasContent(living)
            }
            base = mergeKioskIntakeIntoClinicalForm(currentPatient, base)
            if (!loadedDraft && clinicalFormHasContent(base)) loadedDraft = true
            if (draft?.evolutionNotes?.length) {
              const existingIds = new Set((base.evolutionNotes ?? []).map((note) => note.id))
              const pendingNotes = draft.evolutionNotes.filter((note) => !existingIds.has(note.id))
              if (pendingNotes.length > 0) {
                base.evolutionNotes = sortEvolutionNotesChronologically([
                  ...(base.evolutionNotes ?? []),
                  ...pendingNotes,
                ])
                loadedAgendaNotes = true
              }
            }
          } catch {
            // Borrador opcional.
          }
        }

        const originalNotes = base.evolutionNotes ?? []
        const clockFixedNotes = corregirFechasSesionClinica(originalNotes)
        const evolutionNotes = sortEvolutionNotesChronologically(clockFixedNotes)
        const notesRepaired =
          clockFixedNotes !== originalNotes ||
          evolutionNotes.some(
            (note, index) =>
              !String(originalNotes[index]?.id ?? '').trim() &&
              Boolean(String(note?.id ?? '').trim()),
          )
        if (notesRepaired) {
          base = {
            ...base,
            evolutionNotes,
          }
        }

        if (cancelled) return base

        if (clockFixedNotes !== originalNotes && foreignKey) {
          void persistCorrectedEvolutionSessionClocks(foreignKey).catch(() => undefined)
        }
        if (
          foreignKey &&
          evolutionNotes.some(
            (note, index) =>
              !String(originalNotes[index]?.id ?? '').trim() &&
              Boolean(String(note?.id ?? '').trim()),
          )
        ) {
          void persistRecoveredEvolutionNoteIds(foreignKey).catch(() => undefined)
        }

        if (cancelled) return base

        const hydratedHash = computeClinicalFormHash(base)
        setHydrationHash(hydratedHash)
        markHydratedHash(hydratedHash)

        setClinicalData((prev) => {
          // Tras sync en segundo plano: nunca pisar edición local con firmada/admin.
          if (options?.quiet && prev) {
            const prevRichness = clinicalDocumentRichness(prev)
            const nextRichness = clinicalDocumentRichness(base)
            if (prevRichness < 5 && nextRichness > prevRichness) return base
            if (clinicalFormHasContent(prev) && !clinicalFormHasContent(base)) {
              return prev
            }
            const prevHash = computeClinicalFormHash(prev)
            const nextHash = computeClinicalFormHash(base)
            if (prevHash && nextHash && prevHash !== nextHash && clinicalFormHasContent(prev)) {
              return prev
            }
          }
          return base
        })
        applied = true

        if (!options?.quiet) {
          if (!loadedWithWarning && signedRecord && !loadedDraft) {
            setMessage(
              'Historia clínica activa. Las evoluciones firmadas son inmutables (Res. 1995/1999); odontograma, demografía, plan y exámenes siguen editables.',
            )
          }
          if (currentPatient?.treatmentCompleted) {
            setActiveSection('all')
            if (loadedDraft) {
              setMessage('Historia clínica cargada desde borrador guardado.')
            }
          }
          if (draftClinicalData) {
            setMessage('Borrador de historia clínica cargado desde el registro del paciente.')
            setActiveSection('all')
          } else if (loadedAgendaNotes) {
            setMessage(
              'Se cargaron notas de evolución pendientes desde la agenda (p. ej. inasistencias).',
            )
          }
        }
      } catch {
        if (!cancelled) {
          setClinicalData((prev) => prev ?? shellForm)
          if (!options?.quiet) {
            setMessage('No se pudo cargar la historia clínica. Intente abrir el paciente de nuevo.')
          }
        }
      }
      return base
    }

    void hydrateFromDexie()

    // Sync en segundo plano (máx. 12s): no bloquea la UI.
    const backgroundAbort = new AbortController()
    const backgroundTimer = window.setTimeout(() => backgroundAbort.abort(), 12_000)
    void (async () => {
      try {
        const { runClinicalSyncCycle } = await import('@/services/clinicalSyncService')
        if (backgroundAbort.signal.aborted || cancelled) return
        await Promise.race([
          runClinicalSyncCycle(),
          new Promise<boolean>((resolve) => {
            backgroundAbort.signal.addEventListener('abort', () => resolve(false), { once: true })
          }),
        ])
        if (cancelled || backgroundAbort.signal.aborted) return
        await hydrateFromDexie({ quiet: true })
      } catch {
        // Red lenta/caída: la ficha ya está usable desde Dexie.
      } finally {
        window.clearTimeout(backgroundTimer)
      }
    })()

    return () => {
      cancelled = true
      backgroundAbort.abort()
      window.clearTimeout(backgroundTimer)
      // Si la hidratación no llegó a aplicarse, permitir reintento al remontar.
      if (!applied && clinicalInitForPatientRef.current === id) {
        clinicalInitForPatientRef.current = null
      }
    }
  }, [id, patientForeignKey, professionalLicense, draftClinicalData])

  // Valorados: el pull global ya no trae drafts. Recuperar valuationDraft al abrir.
  useEffect(() => {
    if (!id || !patientForeignKey || draftClinicalData) return
    if (!isValuationOnly) return
    const syncId = patient?.syncId?.trim() || ''
    const localId = patient?.id != null ? String(patient.id) : patientForeignKey
    const documentNumber = String(patient?.documentNumber || '').trim()
    if (!syncId && !localId) return
    if (clinicalData && clinicalDocumentRichness(clinicalData) >= 5) return
    // Solo bloquear reintentos tras éxito; fallos permiten reintentar.
    if (valuationDraftRecoveryRef.current === `ok:${id}`) return

    const requestId = id
    let alive = true
    void (async () => {
      let lastError = ''
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (!alive || valuationDraftRecoveryRef.current === `ok:${requestId}`) return
        try {
          let draft = await getPatientClinicalDraft(patientForeignKey)
          let living = pickLivingDraftForm(draft?.clinicalDraft, draft?.valuationDraft)
          if (!clinicalFormHasContent(living)) {
            const { pullPatientChartOnDemand } = await import('@/services/clinicalSyncService')
            const ok = await pullPatientChartOnDemand(syncId || patient?.kioskOriginId || localId, {
              localId,
              documentNumber,
              kioskOriginId: patient?.kioskOriginId || (syncId.startsWith('kiosk-') ? syncId : ''),
            })
            if (!ok) {
              lastError = 'El servidor no devolvió el borrador de valoración.'
            } else {
              draft = await getPatientClinicalDraft(patientForeignKey)
              living = pickLivingDraftForm(draft?.clinicalDraft, draft?.valuationDraft)
            }
          }
          if (!alive) return
          if (living && clinicalFormHasContent(living)) {
            valuationDraftRecoveryRef.current = `ok:${requestId}`
            setClinicalData((prev) => {
              const recovered = mergeKioskIntakeIntoClinicalForm(patientRef.current, living)
              if (prev && !shouldAdoptIncomingValuation(prev, recovered, false)) return prev
              return {
                ...recovered,
                diagnosticChart: normalizeClinicalDiagnosticChart(recovered.diagnosticChart),
                specializedAnnexes: normalizeSpecializedAnnexes(recovered.specializedAnnexes),
                valuationConsent:
                  recovered.valuationConsent ?? patientRef.current?.valuationConsent ?? null,
              }
            })
            setMessage('Valoración cargada desde el servidor.')
            return
          }
          lastError = lastError || 'No hay borrador de valoración guardado para este paciente.'
        } catch {
          lastError = 'No se pudo recuperar la valoración (red o memoria del servidor).'
        }
        await new Promise((resolve) => window.setTimeout(resolve, 700 * (attempt + 1)))
      }
      if (!alive) return
      if (lastError) {
        setMessage(lastError)
      }
    })()

    return () => {
      alive = false
    }
  }, [
    id,
    patientForeignKey,
    patient?.syncId,
    patient?.kioskOriginId,
    patient?.documentNumber,
    isValuationOnly,
    draftClinicalData,
    clinicalData ? clinicalDocumentRichness(clinicalData) : 0,
  ])

  const handleSaveOdontogram = useCallback(async () => {

    if (!odontogram || !patientForeignKey) return

    const saved = await upsertPatientOdontogram(patientForeignKey, {
      ...odontogram,
      patientId: patientForeignKey,
      updatedAt: new Date().toISOString(),
    })
    setOdontogram((prev) => odontogramAfterPersist(prev ?? odontogram, saved))

    setMessage('Odontograma guardado correctamente.')

    await audit({
      action: 'UPDATE_ODONTOGRAM',
      resourceType: 'odontogram',
      resourceId: String(odontogram.id ?? patientForeignKey),
      details: `Paciente ${patientForeignKey}`,
    })

  }, [odontogram, patientForeignKey, audit])

  const persistPatientIdentification = useCallback(async () => {
    if (!id || !patientForm) {
      return { ok: false as const, error: 'No hay datos de identificación para guardar.' }
    }
    if (!can('patients.write')) {
      return { ok: false as const, error: 'No tiene permisos para actualizar datos del paciente.' }
    }

    const validationError = validatePatientForm(patientForm)
    if (validationError) {
      return { ok: false as const, error: validationError }
    }

    const key = toDexiePrimaryKey(id)
    const current = await db.patients.get(key)
    if (!current) {
      return { ok: false as const, error: 'Paciente no encontrado.' }
    }

    const documentNumber = patientForm.documentNumber.trim()
    const duplicate = await db.patients.where('documentNumber').equals(documentNumber).first()
    if (duplicate && String(duplicate.id) !== String(current.id)) {
      return {
        ok: false as const,
        error: 'Ya existe otro paciente con este número de documento.',
      }
    }

    await db.patients.update(key, {
      ...patientForm,
      documentNumber,
      firstName: patientForm.firstName.trim(),
      lastName: patientForm.lastName.trim(),
      phone: toStoredInternationalPhone(patientForm.phone),
      email: patientForm.email?.trim() || undefined,
      address: patientForm.address?.trim() || undefined,
      city: patientForm.city?.trim() || undefined,
      insurer: patientForm.insurer?.trim() || undefined,
      occupation: patientForm.occupation?.trim() || undefined,
      companionName: patientForm.companionName?.trim() || undefined,
      companionPhone: patientForm.companionPhone?.trim()
        ? toStoredInternationalPhone(patientForm.companionPhone)
        : undefined,
      companionRelationship: patientForm.companionRelationship?.trim() || undefined,
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
    })

    await audit({
      action: 'UPDATE_PATIENT',
      resourceType: 'patient',
      resourceId: id,
      details: `${patientForm.documentType} ${documentNumber} — teléfono/dirección u otros datos de identificación`,
    })

    return { ok: true as const }
  }, [id, patientForm, can, audit])

  useEffect(() => {
    if (!id || !patientForm || !can('patients.write')) return
    if (skipPatientIdentificationAutoSaveRef.current) {
      skipPatientIdentificationAutoSaveRef.current = false
      return
    }
    if (validatePatientForm(patientForm)) return

    const timer = window.setTimeout(() => {
      void persistPatientIdentification()
    }, 1600)

    return () => window.clearTimeout(timer)
  }, [id, patientForm, persistPatientIdentification, can])

  const handleSavePatientIdentification = async () => {
    setSaving(true)
    setMessage('')
    try {
      const result = await persistPatientIdentification()
      setMessage(
        result.ok
          ? 'Datos de identificación actualizados.'
          : result.error,
      )
    } catch {
      setMessage('No se pudieron guardar los datos de identificación.')
    } finally {
      setSaving(false)
    }
  }

  const handleSaveDraft = async () => {
    setSaving(true)
    setMessage('')
    try {
      const patientResult = patientForm ? await persistPatientIdentification() : { ok: true as const }
      if (!patientResult.ok) {
        setMessage(patientResult.error)
        return
      }
      if (odontogram && patientForeignKey) {
        await handleSaveOdontogram()
        setMessage('Datos de identificación y borrador clínico guardados.')
      } else {
        setMessage('Datos de identificación actualizados.')
      }
    } catch {
      setMessage('No se pudo guardar el borrador.')
    } finally {
      setSaving(false)
    }
  }

  const persistValuationDraft = useCallback(async () => {
    if (!id || !clinicalData || !patientForm || !odontogram) return

    const metadata = consentMetadata ?? clinicalData.valuationConsent ?? undefined
    const valuationDraft: ClinicalRecordFormData = {
      ...clinicalData,
      valuationConsent: metadata ?? null,
    }

    await db.patients.update(toDexiePrimaryKey(id), {
      ...patientForm,
      valuationConsent: metadata,
      updatedAt: new Date().toISOString(),
    })

    await savePatientValuationDraft(id, valuationDraft)

    const saved = await upsertPatientOdontogram(id, {
      ...odontogram,
      patientId: patientForeignKey,
      updatedAt: new Date().toISOString(),
    })
    setOdontogram((prev) => odontogramAfterPersist(prev ?? odontogram, saved))
  }, [
    id,
    clinicalData,
    patientForm,
    odontogram,
    consentMetadata,
    patientForeignKey,
  ])

  const handleSaveValuation = async () => {
    if (!patientForm) return

    const validationError = validatePatientForm(patientForm)
    if (validationError) {
      setMessage(validationError)
      return
    }

    setSaving(true)
    try {
      await persistValuationDraft()
      setMessage('Valoración guardada correctamente.')
    } catch {
      setMessage('Error al guardar la valoración.')
    } finally {
      setSaving(false)
    }
  }

  const handleAcceptTreatmentValuation = async () => {
    if (!patientForm || !clinicalData) return

    const patientError = validatePatientForm(patientForm)
    if (patientError) {
      setMessage(`Complete los datos del paciente: ${patientError}`)
      return
    }

    if (!consentAccepted) {
      setMessage('Debe aceptar el consentimiento de valoración.')
      return
    }

    const validationError = validateAcceptTreatment(clinicalData)
    if (validationError) {
      setMessage(validationError)
      return
    }

    const metadata = buildValuationConsentMetadata(user?.id)
    setConsentMetadata(metadata)
    setClinicalData({ ...clinicalData, valuationConsent: metadata })
    setBudgetAccepted(true)
    setMessage(
      'Consentimiento y presupuesto registrados. Puede pasar a la historia completa cuando lo desee.',
    )
  }

  const handleConvertToFullHistory = async () => {
    if (!id || !patientForm || !clinicalData) return

    const validationError = validatePatientForm(patientForm)
    if (validationError) {
      setMessage(validationError)
      return
    }

    setSaving(true)
    try {
      await persistValuationDraft()

      if (consentMetadata) {
        await recordValuationConsentAudit({
          user: user ?? null,
          resourceId: id,
          metadata: consentMetadata,
          patientLabel: `${patientForm.documentType} ${patientForm.documentNumber}`,
        })
      }

      const result = await promoteValuatedToFullHistory({
        patientRouteId: String(patient?.syncId || id),
        patientDexieId: patient?.id ?? id,
        clinicalData: {
          ...clinicalData,
          valuationConsent: consentMetadata ?? clinicalData.valuationConsent ?? null,
        },
        odontogram,
        budgetAccepted,
        patient: patient
          ? {
              kioskIntakeSignature: patient.kioskIntakeSignature,
              anamnesis: (patient as { anamnesis?: unknown }).anamnesis,
            }
          : null,
      })

      if (!result.ok) {
        setMessage(result.reason || 'Error al pasar a historia completa.')
        return
      }

      setMessage(
        result.reason ||
          'Paciente pasó a historia clínica completa.',
      )
      setActiveSection('all')
    } catch {
      setMessage('Error al pasar a historia completa.')
    } finally {
      setSaving(false)
    }
  }

  const handleMoveToCompletedPatients = async () => {
    if (!id || !patient) return

    if (!can('patients.write')) {
      setMessage('No tiene permisos para actualizar el estado del paciente.')
      return
    }

    setSaving(true)
    try {
      if (odontogram) {
        await handleSaveOdontogram()
      }

      if (clinicalData) {
        await savePatientValuationDraft(id, clinicalData)
      }

      await db.patients.update(toDexiePrimaryKey(id), {
        treatmentCompleted: true,
        updatedAt: new Date().toISOString(),
      })

      await audit({
        action: 'VIEW_PATIENT',
        resourceType: 'patient',
        resourceId: id,
        details: `${patient.documentType} ${patient.documentNumber} — tratamiento marcado como terminado`,
      })

      navigate('/pacientes-terminados')
    } catch {
      setMessage('Error al pasar el paciente a tratamientos terminados.')
    } finally {
      setSaving(false)
    }
  }

  const handleReactivatePatient = async () => {
    if (!id || !patient) return

    if (!can('patients.write')) {
      setMessage('No tiene permisos para actualizar el estado del paciente.')
      return
    }

    setSaving(true)
    try {
      await db.patients.update(toDexiePrimaryKey(id), {
        treatmentCompleted: false,
        updatedAt: new Date().toISOString(),
      })

      setMessage('Paciente reactivado en Pacientes Activos.')
      navigate('/pacientes')
    } catch {
      setMessage('Error al reactivar el paciente.')
    } finally {
      setSaving(false)
    }
  }



  const validateClinical = (): boolean => {

    if (!clinicalData || !patient) return false

    const ripsLocationIssue = getFirstBlockingClinicalBudgetIssue(clinicalData.budgetItems)
    if (ripsLocationIssue) {
      setMessage(ripsLocationIssue.message)
      return false
    }

    const menor = esMenorDeEdad(patient.birthDate)
    const planAuth = clinicalData.treatmentPlanAuthorization
    const normalizedConsents = getNormalizedConsents(clinicalData)
    const sealedConsents = normalizedConsents.filter(
      (item) => item.status === 'signed' || item.isLegacyUnified === true,
    )
    const openDrafts = normalizedConsents.filter(
      (item) => item.status === 'draft' && !item.isLegacyUnified,
    )

    if (sealedConsents.length === 0) {
      setMessage(
        'Debe firmar al menos un consentimiento informado por procedimiento antes de cerrar la historia.',
      )
      return false
    }

    if (openDrafts.length > 0) {
      setMessage(
        `Hay ${openDrafts.length} consentimiento(s) en borrador. Séllalos o descártalos antes de cerrar la historia.`,
      )
      return false
    }

    if (planAuth) {
      if (
        !guardianAuthorizationComplete(menor, planAuth.guardianName, planAuth.guardianDocument)
      ) {
        setMessage(
          'El paciente es menor de edad: indique nombre y documento del acudiente en la autorización del plan / presupuesto.',
        )
        return false
      }
      if (planAuth.textAccepted || planAuth.patientSignatureDataUrl || planAuth.professionalSignatureDataUrl) {
        if (!planAuth.textAccepted) {
          setMessage(
            menor
              ? 'El representante legal debe aceptar el plan de tratamiento / presupuesto.'
              : 'El paciente debe aceptar el plan de tratamiento / presupuesto.',
          )
          return false
        }
        if (!planAuth.patientSignatureDataUrl) {
          setMessage(
            menor
              ? 'La firma del representante legal es obligatoria en el plan / presupuesto.'
              : 'La firma del paciente es obligatoria en el plan / presupuesto.',
          )
          return false
        }
        if (!planAuth.professionalSignatureDataUrl) {
          setMessage('La firma del odontólogo es obligatoria en el plan / presupuesto.')
          return false
        }
      }
    }

    return true

  }



  const handleSaveProfileSignature = async (capture: SignatureCaptureResult) => {
    if (!user) {
      throw new Error('No hay un profesional en sesión.')
    }
    const existing = await db.users.get(user.id)
    if (!existing) {
      throw new Error('No se encontró el perfil local para guardar la firma.')
    }
    await db.users.update(user.id, {
      savedSignatureDataUrl: capture.dataUrl,
      savedSignatureMeta: capture.metadata,
    })
    await audit({
      action: 'UPDATE_PROFILE',
      resourceType: 'profile',
      resourceId: user.id,
      details: 'Firma guardada en el perfil del profesional',
    })
    setMessage('Firma guardada en el perfil.')
  }

  const registerMainHistorySignature = async (
    capture: SignatureCaptureResult,
    password: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (!id || !clinicalData || !user || !patient) {
      return { ok: false, error: 'Datos incompletos para firmar.' }
    }
    if (!can('clinical.sign')) {
      return { ok: false, error: 'No tiene permisos para firmar historias clínicas.' }
    }

    const signingUser = await ensureProfessionalDocument(user, clinicalData, applySessionUser)
    const rethusBlocker = getProfessionalSignBlocker(signingUser, clinicalData)
    if (rethusBlocker) return { ok: false, error: rethusBlocker }

    const valid = await confirmUserPassword(user.id, password, user.email)
    if (!valid) {
      return {
        ok: false,
        error: 'Contraseña incorrecta. La firma debe realizarse con su usuario personal.',
      }
    }

    await audit({
      action: 'CONFIRM_SIGN_PASSWORD',
      resourceType: 'clinical_record',
      resourceId: patientForeignKey,
      details: `Confirmación de identidad antes de firmar la historia principal — ${user.email}`,
    })

    let result: Awaited<ReturnType<typeof registerTreatingDentistSignature>>
    try {
      result = await registerTreatingDentistSignature({
        patientId: patientForeignKey,
        professionalId: user.id,
        professionalName,
        professionalDocument: signingUser.documentNumber,
        rethusNumber: signingUser.rethusNumber,
        clinicalData,
        odontogram,
        capture,
        user,
      })
    } catch {
      return { ok: false, error: 'No se pudo firmar y registrar la historia clínica.' }
    }
    if (!result.ok) return result

    await audit({
      action: 'SIGN_CLINICAL_RECORD',
      resourceType: 'clinical_record',
      resourceId: result.recordId,
      details: `Firma del odontólogo tratante — historia clínica principal — ${patient.documentType} ${patient.documentNumber}`,
    })
    setMessage('Historia clínica principal firmada y registrada.')
    return { ok: true }
  }

  const handleSignAndLock = async () => {

    const draftIssues = validateClinicalRecordDraft(clinicalData)
    if (draftIssues.length > 0) {
      setMissingFieldErrors(draftIssues)
      return
    }
    setMissingFieldErrors([])

    if (!id || !clinicalData || !odontogram || !user) return

    if (!can('clinical.sign')) {
      setMessage('No tiene permisos para firmar historias clínicas.')
      return
    }

    const signingUser = await ensureProfessionalDocument(user, clinicalData, applySessionUser)
    const rethusBlocker = getProfessionalSignBlocker(signingUser, clinicalData)
    if (rethusBlocker) {
      setMessage(rethusBlocker)
      return
    }

    if (!validateClinical()) return

    const mismatches = (clinicalData.evolutionNotes ?? []).flatMap((note) =>
      evaluateEvolutionRipsShield(note, user),
    )
    if (mismatches.length > 0) {
      setRipsShieldMismatches(mismatches)
      return
    }

    setShowSignConfirm(true)

  }

  const executeSignAndLock = async (password: string) => {
    if (!id || !clinicalData || !odontogram || !user || !patient) {
      return { ok: false as const, error: 'Datos incompletos para firmar.' }
    }

    const draftIssues = validateClinicalRecordDraft(clinicalData)
    if (draftIssues.length > 0) {
      setShowSignConfirm(false)
      setMissingFieldErrors(draftIssues)
      return { ok: false as const, error: 'Complete la historia clínica antes de cerrar la atención.' }
    }

    const signingUser = await ensureProfessionalDocument(user, clinicalData, applySessionUser)
    const rethusBlocker = getProfessionalSignBlocker(signingUser, clinicalData)
    if (rethusBlocker) {
      return { ok: false as const, error: rethusBlocker }
    }

    const valid = await confirmUserPassword(user.id, password, user.email)
    if (!valid) {
      return {
        ok: false as const,
        error: 'Contraseña incorrecta. Escriba la misma contraseña con la que inició sesión.',
      }
    }

    await audit({
      action: 'CONFIRM_SIGN_PASSWORD',
      resourceType: 'clinical_record',
      resourceId: patientForeignKey,
      details: `Confirmación de identidad antes de firmar — ${user.email}`,
    })

    setSaving(true)
    setMessage('')

    try {
      await handleSaveOdontogram()

      const normalizedClinicalData = normalizeClinicalRecordPayments(clinicalData, user.id)

      const odontogramSnapshot = {
        ...odontogram,
        patientId: patientForeignKey,
        updatedAt: new Date().toISOString(),
      }

      const now = new Date().toISOString()

      const preparedNotes = (normalizedClinicalData.evolutionNotes ?? []).map((note) => ({
        ...note,
        authorUserId: note.authorUserId ?? user.id,
        authorEmail: note.authorEmail ?? user.email,
        professionalName: note.professionalName || professionalName,
        professionalLicense: note.professionalLicense || professionalLicense || signingUser.documentNumber,
      }))

      const signedEvolutionNotes = await Promise.all(
        preparedNotes.map(async (note) => {
          if (isEvolutionNoteImmutable(note)) return note
          if (validateEvolutionNote(note).length > 0) return note
          return finalizeEvolutionNote(note, now)
        }),
      )
      const sortedEvolutionNotes = sortEvolutionNotesChronologically(signedEvolutionNotes)

      for (const note of sortedEvolutionNotes) {
        if (isEvolutionNoteImmutable(note)) {
          await ensureEvolutionNoteOutboxCreate(patientForeignKey, note)
        }
      }

      const recordPayload = {

        patientId: patientForeignKey,

        professionalId: user.id,

        anamnesis: normalizedClinicalData.anamnesis,

        stomatologicalExam: normalizedClinicalData.stomatologicalExam,

        specializedAnnexes: normalizedClinicalData.specializedAnnexes,

        diagnosticChart: normalizedClinicalData.diagnosticChart,

        odontogramSnapshot,

        diagnoses: normalizedClinicalData.diagnoses,

        diagnosisNotes: normalizedClinicalData.diagnosisNotes ?? '',

        findings: normalizedClinicalData.findings,

        treatmentPlan: normalizedClinicalData.treatmentPlan,

        treatmentPlanNotes: normalizedClinicalData.treatmentPlanNotes ?? '',

        budgetItems: normalizedClinicalData.budgetItems,

        orthodonticsBudget: normalizedClinicalData.orthodonticsBudget,

        dentalImplantsBudget: normalizedClinicalData.dentalImplantsBudget,

        budget: normalizedClinicalData.budget,

        paymentPlan: normalizedClinicalData.paymentPlan,

        paymentControl: normalizedClinicalData.paymentControl,

        paymentControlLines: normalizedClinicalData.paymentControlLines ?? [],

        orthodonticsPaymentControl: normalizedClinicalData.orthodonticsPaymentControl ?? [],

        evolutionNotes: sortedEvolutionNotes,

        informedConsent: normalizedClinicalData.informedConsent,

        treatmentPlanAuthorization: normalizedClinicalData.treatmentPlanAuthorization ?? null,

      }



      const contentHash = await computeContentHash(serializeForHash(recordPayload))


      const recordId = await db.clinicalRecords.add({

        patientId: patientForeignKey,

        professionalId: user.id,

        anamnesis: normalizedClinicalData.anamnesis,

        stomatologicalExam: normalizedClinicalData.stomatologicalExam,

        specializedAnnexes: normalizedClinicalData.specializedAnnexes,

        diagnosticChart: normalizedClinicalData.diagnosticChart,

        odontogramSnapshot,

        diagnoses: normalizedClinicalData.diagnoses,

        diagnosisNotes: normalizedClinicalData.diagnosisNotes ?? '',

        findings: normalizedClinicalData.findings,

        treatmentPlan: normalizedClinicalData.treatmentPlan,

        treatmentPlanNotes: normalizedClinicalData.treatmentPlanNotes ?? '',

        budgetItems: normalizedClinicalData.budgetItems,

        orthodonticsBudget: normalizedClinicalData.orthodonticsBudget,

        dentalImplantsBudget: normalizedClinicalData.dentalImplantsBudget,

        budget: normalizedClinicalData.budget,

        paymentPlan: normalizedClinicalData.paymentPlan,

        paymentControl: normalizedClinicalData.paymentControl,

        paymentControlLines: normalizedClinicalData.paymentControlLines ?? [],

        orthodonticsPaymentControl: normalizedClinicalData.orthodonticsPaymentControl ?? [],

        evolutionNotes: sortedEvolutionNotes,

        informedConsent: {

          ...normalizedClinicalData.informedConsent,

          signedAt: now,

        },

        treatmentPlanAuthorization: normalizedClinicalData.treatmentPlanAuthorization
          ? {
              ...normalizedClinicalData.treatmentPlanAuthorization,
              signedAt:
                normalizedClinicalData.treatmentPlanAuthorization.signedAt?.trim() || now,
            }
          : null,

        contentHash,

        isLocked: true,

        signedAt: now,

        createdAt: now,

        updatedAt: now,

      })



      await createDigitalSignature({
        recordId: String(recordId),
        recordType: 'clinical_record',
        capture: {
          dataUrl: clinicalData.informedConsent.professionalSignatureDataUrl!,
          metadata: clinicalData.informedConsent.professionalSignatureMeta!,
        },
        contentHash,
        user,
        signedByName: professionalName,
        signedByDocument: signingUser.documentNumber,
      })

      if (clinicalData.informedConsent.patientSignatureDataUrl) {
        await createDigitalSignature({
          recordId: String(recordId),
          recordType: 'consent',
          capture: {
            dataUrl: clinicalData.informedConsent.patientSignatureDataUrl,
            metadata: clinicalData.informedConsent.patientSignatureMeta!,
          },
          contentHash,
          user,
          signedByName: `${patient.firstName} ${patient.lastName}`,
          signedByDocument: patient.documentNumber,
        })
      }

      const signedForm = { ...normalizedClinicalData, evolutionNotes: sortedEvolutionNotes }
      setClinicalData(signedForm)
      setViewMode('edit')
      setViewingRecord(null)
      setIsLocked(false)
      setShowSignConfirm(false)

      await clearPatientClinicalDraft(patientForeignKey)

      await audit({
        action: 'SIGN_CLINICAL_RECORD',
        resourceType: 'clinical_record',
        resourceId: String(recordId),
        details: `Paciente ${patient.documentType} ${patient.documentNumber} — usuario ${user.email}`,
      })

      const muvNotice =
        recordId == null
          ? ''
          : await reportarAtencionCerradaAlMuv({
              recordKey: recordId,
              patient,
              professional: signingUser,
              signedAt: now,
              record: {
                patientId: patientForeignKey,
                professionalId: user.id,
                diagnoses: normalizedClinicalData.diagnoses,
                evolutionNotes: sortedEvolutionNotes,
                paymentControl: normalizedClinicalData.paymentControl,
                orthodonticsPaymentControl: normalizedClinicalData.orthodonticsPaymentControl ?? [],
                budget: normalizedClinicalData.budget,
                signedAt: now,
              },
            })

      setMessage(
        'Atención cerrada para facturación. Las evoluciones firmadas quedaron bloqueadas como folio (Res. 1995/1999). Odontograma, plan y exámenes siguen editables. Hash: ' +
          contentHash.slice(0, 16) +
          '…' +
          (muvNotice ? ` ${muvNotice}` : ''),
      )
      return { ok: true as const }
    } catch {
      setMessage('Error al firmar la historia clínica.')
      return { ok: false as const, error: 'Error al firmar la historia clínica.' }
    } finally {
      setSaving(false)
    }
  }



  const handleViewRecord = async (recordId: string) => {
    const key = toDexiePrimaryKey(recordId)
    const record = await db.clinicalRecords.get(key)

    if (!record) return

    const integrity = await verifyClinicalRecordIntegrity(record)
    setIntegrityStatus({ valid: integrity.valid, computedHash: integrity.computedHash })
    await audit({
      action: integrity.valid ? 'VIEW_CLINICAL_RECORD' : 'VERIFY_INTEGRITY',
      resourceType: 'clinical_record',
      resourceId: recordId,
      details: integrity.valid
        ? `Historia firmada ${record.signedAt?.slice(0, 10) ?? ''}`
        : 'Integridad comprometida — hash no coincide',
      success: integrity.valid,
    })

    const safeRecord = normalizeClinicalRecordForExport(record)

    setViewingRecord(safeRecord)

    setViewMode('view-record')

    setClinicalData(clinicalRecordToFormData(safeRecord, professionalLicense))

    const liveOdontogram = id ? await getOdontogramByPatientRouteId(id) : null
    const visibleOdontogram = pickOdontogram(liveOdontogram, safeRecord.odontogramSnapshot)
    if (visibleOdontogram) {
      setOdontogram(
        ensureOdontogramTeeth({
          ...visibleOdontogram,
          dentitionType: visibleOdontogram.dentitionType ?? 'permanente',
          isInitialState: visibleOdontogram.isInitialState ?? false,
        }),
      )
    }

    setIsLocked(true)
  }

  const handleExportPortabilityAudit = async (
    format: ClinicalHistoryExportFormat,
    recordCount: number,
  ) => {
    if (!patient || !id) return
    await audit({
      action: 'EXPORT_PORTABILITY',
      resourceType: 'portability',
      resourceId: String(patient.id ?? id),
      details: `${EXPORT_FORMAT_LABELS[format]} — ${recordCount} atención(es) — ${patient.documentType} ${patient.documentNumber}`,
    })
    setMessage('Historia clínica exportada correctamente.')
  }

  const handleNewRecord = async () => {
    setViewMode('edit')
    setViewingRecord(null)
    setIntegrityStatus(null)
    setIsLocked(false)

    if (patientForeignKey) {
      const latest =
        (await getLatestSignedClinicalRecord(patientForeignKey)) ??
        (await getLatestClinicalRecord(patientForeignKey))
      if (latest) {
        let form = clinicalRecordToFormData(
          normalizeClinicalRecordForExport(latest),
          professionalLicense,
        )
        const draft = await getPatientClinicalDraft(patientForeignKey)
        const living = pickLivingDraftForm(draft?.clinicalDraft, draft?.valuationDraft)
        if (draft && living) {
          form = mergeLivingChart(
            form,
            {
              ...living,
              diagnosticChart: normalizeClinicalDiagnosticChart(living.diagnosticChart),
            },
            true,
          )
          form = {
            ...form,
            specializedAnnexes: normalizeSpecializedAnnexes(form.specializedAnnexes),
          }
        }
        const nextHash = computeClinicalFormHash(form)
        setHydrationHash(nextHash)
        markHydratedHash(nextHash)
        setClinicalData(form)
      } else {
        setClinicalData(createEmptyClinicalForm(professionalLicense, professionalLicense))
      }
    } else {
      setClinicalData(createEmptyClinicalForm(professionalLicense, professionalLicense))
    }

    if (id) {
      const existing = await getOdontogramByPatientRouteId(id)
      const draft = patientForeignKey ? await getPatientClinicalDraft(patientForeignKey) : null
      const signed = patientForeignKey
        ? await getLatestSignedClinicalRecord(patientForeignKey)
        : null
      const visible = pickOdontogramFromCandidates([
        existing,
        draft?.odontogramDraft,
        signed?.odontogramSnapshot,
      ])
      if (visible) {
        setOdontogram(
          ensureOdontogramTeeth({
            ...visible,
            dentitionType: visible.dentitionType ?? 'permanente',
            isInitialState: visible.isInitialState ?? false,
          }),
        )
      } else {
        setOdontogram(createDefaultOdontogram(patientForeignKey, ALL_TEETH_NUMBERS))
      }
    }

    setMessage(
      'Historia clínica activa. El bloqueo aplica solo a cada evolución firmada (Res. 1995/1999).',
    )
  }



  const sections: ClinicalNavSection[] = canViewClinical
    ? isValuationOnly && viewMode === 'edit' && !isTreatmentCompleted
      ? [{ id: 'all', label: 'Valoración rápida' }]
      : [
        { id: 'all', label: 'Historia completa', row: 1 },
        { id: 'identificacion', label: 'Identificación', row: 1 },
        { id: 'anamnesis', label: 'Anamnesis', row: 1 },
        { id: 'examen', label: 'Examen', row: 1 },
        { id: 'odontograma', label: 'Odontograma', row: 1 },
        { id: 'diagnosticos', label: 'Diagnósticos', row: 1 },
        { id: 'examenes', label: 'Exámenes', row: 1 },
        { id: 'anexos', label: 'Anexos', row: 1 },
        { id: 'tratamiento', label: 'Tratamiento', row: 1 },
        { id: 'plan-pagos', label: 'Plan y control de pagos', row: 1 },
        { id: 'firma-tratante', label: 'Firma del odontólogo', row: 1 },
        { id: 'consentimiento', label: 'Consentimiento', row: 1 },
        { id: 'evolucion', label: 'Evolución', row: 1 },
        ...(can('invoices.read')
          ? [
              {
                id: 'cuentas-facturas',
                label: 'Mis Cuentas y Facturas',
                row: 2 as const,
              },
            ]
          : []),
        ...(can('export.portability')
          ? [
              {
                id: 'exportacion',
                label: clinicalSectionTitle(
                  CLINICAL_HISTORY_SECTION_NUMBERS.exportacionHistoria,
                  'Exportación de Historia Clínica',
                ),
                row: 1 as const,
              },
            ]
          : []),
      ]
    : [{ id: 'identificacion', label: 'Identificación' }]

  const primarySections = sections.filter((section) => section.row !== 2)
  const secondarySections = sections.filter((section) => section.row === 2)



  if (
    authLoading ||
    patientQuery === undefined ||
    (patientQuery === null && remotePatientLookup === 'loading' && !recoveredPatient)
  ) {

    return <p className="text-slate-500">Cargando paciente...</p>

  }



  if (patient === null) {

    return (

      <div className="space-y-4">

        <Link to="/pacientes" className="text-sm text-dental-600 hover:underline">

          ← Volver a pacientes

        </Link>

        <div className="card text-center">

          <p className="text-slate-700">No se encontró el paciente con ID: {id}</p>

          <Link to="/pacientes" className="btn-primary mt-4 inline-flex">

            Ir a lista de pacientes

          </Link>

        </div>

      </div>

    )

  }

  const exportPanel =
    can('export.portability') && user ? (
      <ClinicalHistoryExportPanel
        patientRouteId={id!}
        patient={patient}
        professional={user}
        clinicalData={clinicalData}
        odontogram={odontogram}
        onExported={handleExportPortabilityAudit}
      />
    ) : null

  return (

    <ErrorBoundary title="Error al cargar la historia clínica del paciente">

    <div className="space-y-6">

      {workingOffline && !isArchiveView ? (
        <div
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          Sin conexión a internet: trabajando en modo local. Los cambios se subirán al reconectar.
        </div>
      ) : null}

      {versionConflict && !isArchiveView ? (
        <div
          role="alertdialog"
          aria-modal="true"
          className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          <p className="font-medium">Conflicto de versión (HTTP 409)</p>
          <p className="mt-1">{versionConflict.message}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-primary text-xs"
              onClick={() => {
                setVersionConflict(null)
                void (async () => {
                  const syncId = patient?.syncId || id
                  if (!syncId) {
                    window.location.reload()
                    return
                  }
                  try {
                    const { pullPatientChartOnDemand } = await import(
                      '@/services/clinicalSyncService'
                    )
                    await pullPatientChartOnDemand(String(syncId), {
                      localId: patient?.id != null ? String(patient.id) : id,
                      documentNumber: patient?.documentNumber,
                      kioskOriginId: patient?.kioskOriginId,
                    })
                    seedServerVersion(versionConflict.serverVersion)
                    window.location.reload()
                  } catch {
                    window.location.reload()
                  }
                })()
              }}
            >
              Recargar del servidor
            </button>
            <button
              type="button"
              className="btn-secondary text-xs"
              onClick={() => {
                setVersionConflict(null)
                setMessage(
                  'Se conservó su edición local. Quedará en pending_sync hasta poder fusionar o confirmar en el servidor.',
                )
              }}
            >
              Conservar mi edición local
            </button>
          </div>
        </div>
      ) : null}

      {leaveModalOpen && navigationBlocker.state === 'blocked' ? (
        <div
          role="alertdialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
            <h2 className="text-base font-semibold text-slate-900">
              Hay cambios sin confirmar en el servidor
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              La ficha está en{' '}
              <span className="font-medium">{persistenceState}</span>. Si sale ahora, puede
              perderse lo que aún no confirmó PostgreSQL.
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn-secondary text-sm"
                onClick={() => {
                  setLeaveModalOpen(false)
                  navigationBlocker.reset?.()
                }}
              >
                Seguir editando
              </button>
              <button
                type="button"
                className="btn-primary text-sm"
                onClick={() => {
                  setLeaveModalOpen(false)
                  void flushNowAndWait().finally(() => {
                    navigationBlocker.proceed?.()
                  })
                }}
              >
                Guardar y salir
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">

        <div>

          <Link
            to={
              isValuationOnly
                ? '/pacientes-valorados'
                : isTreatmentCompleted
                  ? '/pacientes-terminados'
                  : '/pacientes'
            }
            className="text-sm text-dental-600 hover:underline"
          >

            ← Volver a{' '}
            {isValuationOnly
              ? 'pacientes valorados'
              : isTreatmentCompleted
                ? 'pacientes terminados'
                : 'pacientes activos'}

          </Link>

          <h1 className={`mt-1 ${CLINICAL_HISTORY_PAGE_TITLE_CLASS}`}>

            {canViewClinical
              ? showRapidValuation
                ? 'Valoración Rápida'
                : 'Historia Clínica Odontológica'
              : 'Registro del Paciente'}

          </h1>

          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="text-lg font-semibold text-slate-900">
              {patient.firstName} {patient.lastName} — {patient.documentType} {patient.documentNumber}
            </span>
            {patient.insurer && (
              <span className="text-base font-normal text-slate-500">· {patient.insurer}</span>
            )}
            {canViewClinical && !showRapidValuation && patientForeignKey && (
              <ClinicalSignatureStatus patientId={patientForeignKey} />
            )}
          </p>

          <HistoriaCreadaEn createdAt={patient.createdAt} className="mt-3" />

          <div className="mt-3">
            <ExternalHistoryRdaPanel
              variant="compact"
              patient={{
                ...patient,
                documentType: patientForm?.documentType ?? patient.documentType,
                documentNumber: patientForm?.documentNumber ?? patient.documentNumber,
                phone: patientForm?.phone ?? patient.phone,
              }}
              canRequest={can('patients.write') && !isArchiveView}
            />
          </div>

        </div>

        <div className="flex flex-wrap items-center gap-2">

          {!isArchiveView && (
            <ClinicalPersistenceBadge cloudSyncStatus={clinicalCloudSyncStatus} />
          )}
          {clinicalAutoSaveLabel && !isArchiveView && (
            <span
              className={`rounded-full px-3 py-1 text-sm font-medium ${
                clinicalSaveStatus === 'error'
                  ? 'bg-red-100 text-red-800'
                  : clinicalAutoSaving
                    ? 'bg-amber-100 text-amber-800'
                    : 'bg-slate-100 text-slate-600'
              }`}
            >
              {clinicalAutoSaveLabel}
            </span>
          )}

          {isArchiveView && (

            <span className="rounded-full bg-green-100 px-3 py-1 text-sm font-medium text-green-800">

              Snapshot de atención firmada

            </span>

          )}

          {viewMode === 'view-record' && (

            <button type="button" onClick={() => void handleNewRecord()} className="btn-secondary text-sm">

              Volver a historia activa

            </button>

          )}

        </div>

      </div>



      {canViewClinical && !showRapidValuation && (
        <div className="hidden">
          <ClinicalRecordList patientId={patientForeignKey} onSelectRecord={handleViewRecord} />
        </div>
      )}

      {canViewClinical && sections.length > 1 && (
      <div className="clinical-section-nav space-y-2">

        {primarySections.length > 0 && (
        <div className="flex flex-wrap gap-2">

        {primarySections.map((s) => (

          <button

            key={s.id}

            type="button"

            onClick={() => setActiveSection(s.id)}

            className={`nav-pill-sm ${

              activeSection === s.id ? 'nav-pill-active' : 'nav-pill-inactive'

            }`}

          >

            {s.label}

          </button>

        ))}

        </div>
        )}

        {secondarySections.length > 0 && (
        <div className="flex flex-wrap gap-2">

        {secondarySections.map((s) => (

          <button

            key={s.id}

            type="button"

            onClick={() => setActiveSection(s.id)}

            className={`nav-pill-sm ${

              activeSection === s.id ? 'nav-pill-active' : 'nav-pill-inactive'

            }`}

          >

            {s.label}

          </button>

        ))}

        </div>
        )}

      </div>
      )}

      {(activeSection === 'all' || activeSection === 'identificacion') && !showRapidValuation && (

        <div id="clinical-section-identificacion">

        <PatientIdentificationSummary
          patient={patient}
          form={patientForm}
          onChange={setPatientForm}
          canEdit={can('patients.write')}
          disabled={!can('patients.write')}
          saving={saving}
          onSave={() => void handleSavePatientIdentification()}
        />

        {!canViewClinical && (
          <div className="card mt-4 border-amber-200 bg-amber-50 text-sm text-amber-900">
            Su rol de recepción permite consultar y actualizar datos básicos del paciente. El acceso a
            historia clínica, odontograma y diagnósticos está restringido.
          </div>
        )}

        </div>

      )}



      {canViewClinical &&
        !clinicalData &&
        activeSection !== 'identificacion' &&
        activeSection !== 'exportacion' &&
        activeSection !== 'cuentas-facturas' && (
          <div className="card">
            <p className="text-sm text-slate-500">Cargando historia clínica...</p>
          </div>
        )}

      {canViewClinical &&
        clinicalData &&
        (activeSection === 'all' ||
          (activeSection !== 'identificacion' &&
            activeSection !== 'exportacion' &&
            activeSection !== 'cuentas-facturas')) && (

        <div className="space-y-4">

          {showClinicalVoiceAssistant && !showRapidValuation && (
            <VoiceClinicalAssistant disabled={livingChartLocked} context={clinicalVoiceContext} />
          )}

        {showRapidValuation && patientForm ? (
          <RapidValuationForm
            key={`valuation-${patientForeignKey}`}
            patientData={patientForm}
            onPatientDataChange={(data) => {
              setPatientForm(data)
              setBudgetAccepted(false)
              setConsentMetadata(null)
              setConsentAccepted(false)
            }}
            patient={patient}
            initialData={clinicalData}
            odontogram={odontogram}
            onChange={setClinicalData}
            consentAccepted={consentAccepted}
            onConsentAcceptedChange={(accepted) => {
              setConsentAccepted(accepted)
              if (!accepted) {
                setBudgetAccepted(false)
                setConsentMetadata(null)
              }
            }}
            consentRecordedAt={consentMetadata?.consentimientoTimestamp ?? null}
            onAcceptTreatment={handleAcceptTreatmentValuation}
            acceptingTreatment={saving}
            disabled={isArchiveView}
          />
        ) : (
        <ClinicalHistoryForm

          key={viewingRecord?.id ?? 'new'}

          initialData={clinicalData}

          odontogram={odontogram}

          onChange={setClinicalData}

          onOdontogramChange={setOdontogram}

          disabled={isArchiveView}
          lockLivingChart={livingChartLocked}
          cloudSyncStatus={clinicalCloudSyncStatus}

          professionalName={professionalName}

          professionalLicense={professionalLicense}

          authorUserId={user?.id}

          authorEmail={user?.email}

          activeSection={activeSection}

          exportSection={exportPanel}

          patientId={patientForeignKey}

          encounterId={clinicalEncounterId}

          clinicalRecordId={viewingRecord?.id}

          clinicalUser={user ?? null}

          patientName={`${patient.firstName} ${patient.lastName}`.trim()}

          patientDocument={`${patient.documentType} ${patient.documentNumber}`.trim()}
          patientDocumentType={patient.documentType}
          patientDocumentNumber={patient.documentNumber}
          patientBirthDate={patient.birthDate}
          patientGender={patient.gender}
          patientRegime={patient.regime}
          patientMunicipalityCode={patient.municipalityCode}
          patientEmail={patient.email}
          canSignMainHistory={can('clinical.sign')}
          savedSignature={savedSignature}
          onSaveProfileSignature={handleSaveProfileSignature}
          onRegisterMainHistorySignature={registerMainHistorySignature}
          onConsentImmediatePersist={async (informedConsents: SignedConsentRecord[]) => {
            if (!id) return
            const nextForm = clinicalData
              ? { ...clinicalData, informedConsents }
              : null
            if (!nextForm) return
            setClinicalData(nextForm)
            await savePatientClinicalDraft(id, nextForm, odontogram, {
              source: 'manual_flush',
            })
            await flushNowAndWait()
          }}

        />

        )}

        </div>

      )}



      {canViewClinical && viewingRecord && viewMode === 'view-record' && patient && user && (

        <div className="space-y-4">

          <div className="card bg-slate-50">

            <p className="text-sm text-slate-600">

              Snapshot de atención firmada el{' '}

              {viewingRecord.signedAt

                ? new Date(viewingRecord.signedAt).toLocaleString('es-CO')

                : '—'}

              {viewingRecord.contentHash && (

                <span className="ml-2 font-mono text-xs text-slate-400">

                  Hash: {viewingRecord.contentHash.slice(0, 24)}…

                </span>

              )}

            </p>
            <p className="mt-2 text-xs text-slate-500">
              Res. 1995/1999: este paquete no congela el expediente. Odontograma, plan futuro y
              exámenes siguen en la historia activa; las evoluciones firmadas solo se complementan
              con notas de aclaración.
            </p>

            {integrityStatus && (
              <p
                className={`mt-2 text-sm font-medium ${
                  integrityStatus.valid ? 'text-green-700' : 'text-red-700'
                }`}
              >
                {integrityStatus.valid
                  ? '✓ Integridad verificada — el contenido coincide con el hash de firma (Ley 527).'
                  : '⚠ Integridad comprometida — el registro pudo haber sido alterado.'}
              </p>
            )}

          </div>

          <SignatureAuditTrail recordId={String(viewingRecord.id ?? '')} />

          {can('clinical.sign') && (
            <ClinicalRecordAddendumPanel
              record={viewingRecord}
              patientId={patientForeignKey}
              user={user}
            />
          )}

          {can('export.rips') && (
          <div className="card">

            <h3 className={`mb-4 ${CLINICAL_SECTION_TITLE_CLASS}`}>

              Exportar RIPS de esta atención

            </h3>

            <RipsExportForm

              sources={[{ record: viewingRecord, patient }]}

              professional={user}

              onExported={(info) => {
                void guardarCuvEnNotas(
                  idsNotaDeFuentes([{ record: viewingRecord, patient }]),
                  info.cuv,
                )
                audit({
                  action: 'EXPORT_RIPS',
                  resourceType: 'rips',
                  resourceId: String(viewingRecord.id),
                  details: `Exportación RIPS atención individual. CUV ${info.cuv}`,
                })
              }}

            />

          </div>
          )}

          {can('export.fhir') && (
          <div className="card">

            <h3 className={`mb-4 ${CLINICAL_SECTION_TITLE_CLASS}`}>

              Exportar FHIR de esta atención

            </h3>

            <FhirExportForm

              sources={[{ record: viewingRecord, patient }]}

              professional={user}

              onExported={() =>
                audit({
                  action: 'EXPORT_FHIR',
                  resourceType: 'fhir',
                  resourceId: String(viewingRecord.id),
                  details: 'Exportación FHIR atención individual',
                })
              }

            />

          </div>
          )}

        </div>

      )}



      {message && (

        <div

          className={`whitespace-pre-line rounded-lg px-4 py-3 text-sm ${

            message.includes('correctamente') || message.includes('guardado')

              ? 'bg-green-50 text-green-800'

              : 'bg-red-50 text-red-700'

          }`}

        >

          {message}

        </div>

      )}



      {exportPanel && activeSection === 'exportacion' && (
        <div id="clinical-section-exportacion">{exportPanel}</div>
      )}

      {can('invoices.read') && activeSection === 'cuentas-facturas' && patient && (
        <div id="clinical-section-cuentas-facturas">
          <InvoiceLedgerPanel
            patientId={patientForeignKey}
            patient={patient}
            liveClinicalData={clinicalData}
            showPatientColumn={false}
            description="Facturas de este paciente registradas en control de pagos y ortodoncia, en orden consecutivo."
          />
        </div>
      )}

      {canViewClinical &&
        !showRapidValuation &&
        !isTreatmentCompleted &&
        can('patients.write') && (
          <div className="card border border-teal-200 bg-teal-50/50">
            <h3 className="text-sm font-semibold text-slate-800">Cierre de tratamiento</h3>
            <p className="mt-1 text-sm text-slate-600">
              Cuando el tratamiento del paciente haya finalizado, puede archivarlo en Pacientes
              Terminados. Dejará de aparecer en Pacientes Activos, pero su historia clínica seguirá
              disponible.
            </p>
            <button
              type="button"
              onClick={handleMoveToCompletedPatients}
              disabled={saving}
              className="btn-primary mt-4"
            >
              {saving ? 'Procesando...' : 'Pasar a Pacientes Terminados'}
            </button>
          </div>
        )}

      {canViewClinical &&
        !showRapidValuation &&
        isTreatmentCompleted &&
        can('patients.write') && (
          <div className="card border border-dental-200 bg-dental-50/50">
            <h3 className="text-sm font-semibold text-slate-800">Reactivar paciente</h3>
            <p className="mt-1 text-sm text-slate-600">
              Si el paciente requiere continuar tratamiento o nuevas atenciones, puede devolverlo a
              Pacientes Activos. Dejará de aparecer en Pacientes Terminados.
            </p>
            <button
              type="button"
              onClick={handleReactivatePatient}
              disabled={saving}
              className="btn-primary mt-4"
            >
              {saving ? 'Procesando...' : 'Reactivar en Pacientes Activos'}
            </button>
          </div>
        )}



      {!isArchiveView && showRapidValuation && (
        <div className="sticky bottom-4 flex flex-wrap gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-lg">
          <button
            type="button"
            onClick={handleConvertToFullHistory}
            disabled={saving}
            className="btn-primary"
          >
            {saving ? 'Guardando...' : 'Pasar a Historia Completa'}
          </button>
          <button
            type="button"
            onClick={handleSaveValuation}
            disabled={saving}
            className="btn-secondary"
          >
            {saving ? 'Guardando...' : 'Guardar valoración'}
          </button>
        </div>
      )}

      {!isArchiveView && !showRapidValuation && (
        <div className="hidden">
          <div className="sticky bottom-4 flex gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-lg">
            <button type="button" onClick={() => void handleSaveDraft()} className="btn-secondary">
              Guardar borrador
            </button>

            {can('clinical.sign') && (
              <button
                type="button"
                onClick={handleSignAndLock}
                disabled={saving}
                className="btn-primary"
              >
                {saving ? 'Cerrando atención...' : 'Cerrar atención (snapshot RIPS)'}
              </button>
            )}
          </div>
        </div>
      )}

      <MissingFieldsAlert
        errors={missingFieldErrors}
        onClose={() => setMissingFieldErrors([])}
      />
      <RipsShieldModal
        open={ripsShieldMismatches.length > 0}
        mismatches={ripsShieldMismatches}
        onChangeProcedure={() => setRipsShieldMismatches([])}
      />
      <SignConfirmationModal
        open={showSignConfirm}
        title="Cerrar atención y firmar evoluciones"
        description="Se firmarán las evoluciones completas (folios inmutables, Res. 1995/1999) y se guardará un snapshot para facturación/RIPS. El odontograma, los datos demográficos, el plan futuro y los exámenes del expediente no se bloquean. Las correcciones de un folio firmado se hacen con notas de aclaración."
        userEmail={user?.email ?? ''}
        onConfirm={executeSignAndLock}
        onCancel={() => setShowSignConfirm(false)}
      />

    </div>

    </ErrorBoundary>

  )

}


