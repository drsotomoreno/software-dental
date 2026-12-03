import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { db } from '@/db/database'
import { useAuth } from '@/contexts/AuthContext'
import { useAudit } from '@/hooks/useAudit'
import type { PatientFormData } from '@/types/patient'
import { DEFAULT_PATIENT_PHASE } from '@/types/patient'
import type { ClinicalRecordFormData } from '@/types/clinicalRecord'
import type { OdontogramData } from '@/types/odontogram'
import type { ValuationConsentMetadata } from '@/types/valuationConsent'
import { ALL_TEETH_NUMBERS } from '@/constants/dental'
import { RapidValuationForm, createEmptyClinicalForm } from '@/components/clinical'
import { createDefaultOdontogram } from '@/types/odontogram'
import { useToast } from '@/hooks/useToast'
import { Toast } from '@/components/ui/Toast'
import {
  buildValuationConsentMetadata,
  recordValuationConsentAudit,
} from '@/utils/valuationConsent'
import { savePatientValuationDraft } from '@/utils/patientClinicalDraft'
import { mergeKioskIntakeIntoClinicalForm } from '../../shared/kioskIntakeBridge.js'
import { promoteValuatedToFullHistory } from '@/utils/promoteValuatedToFullHistory'
import { reassignPendingRdaToPatient } from '@/services/rdaExternalHistoryService'
import { getStoredApiAuth } from '@/services/apiAuthService'
import { accessTier } from '@/utils/subscriptionAccess'
import { TRIAL_PATIENT_LIMIT_MESSAGE } from '@/utils/trialLimits'
import { HistoriaCreadaEn } from '@/components/clinical/HistoriaCreadaEn'
import { selloAperturaPaciente } from '../../shared/patientOpenedAt.js'
import { toStoredInternationalPhone } from '@/utils/phoneInternational'

const initialForm: PatientFormData = {
  documentType: 'CC',
  documentNumber: '',
  firstName: '',
  lastName: '',
  birthDate: '',
  gender: 'M',
  phone: '',
  email: '',
  address: '',
  city: '',
  insurer: '',
  regime: 'particular',
  municipalityCode: '',
  occupation: '',
  companionName: '',
  companionPhone: '',
  companionRelationship: '',
}

function validatePatientForm(form: PatientFormData): string | null {
  if (!form.documentNumber.trim()) return 'El número de documento es obligatorio.'
  if (!form.firstName.trim()) return 'Los nombres son obligatorios.'
  if (!form.lastName.trim()) return 'Los apellidos son obligatorios.'
  if (!form.birthDate) return 'La fecha de nacimiento es obligatoria.'
  if (!form.phone.trim()) return 'El teléfono es obligatorio.'
  return null
}

export function NewPatientPage() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const { audit } = useAudit()

  const [form, setForm] = useState<PatientFormData>(initialForm)
  const [odontogram] = useState<OdontogramData>(() =>
    createDefaultOdontogram('draft', ALL_TEETH_NUMBERS, 'permanente'),
  )
  const [clinicalData, setClinicalData] = useState<ClinicalRecordFormData | null>(null)
  const [consentAccepted, setConsentAccepted] = useState(false)
  const [consentMetadata, setConsentMetadata] = useState<ValuationConsentMetadata | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const { toastMessage, showToast, clearToast } = useToast()

  const professionalLicense = user?.documentNumber ?? ''

  useEffect(() => {
    if (!clinicalData) {
      setClinicalData(createEmptyClinicalForm(professionalLicense, professionalLicense))
    }
  }, [clinicalData, professionalLicense])

  const resetValuationProgress = () => {
    setConsentAccepted(false)
    setConsentMetadata(null)
    setClinicalData((prev) => (prev ? { ...prev, valuationConsent: null } : prev))
  }

  const resolveConsentMetadata = (): ValuationConsentMetadata | null => {
    if (!consentAccepted) return null
    if (consentMetadata) return consentMetadata
    const metadata = buildValuationConsentMetadata(user?.id)
    setConsentMetadata(metadata)
    return metadata
  }

  const ensureClinicalData = (): ClinicalRecordFormData => {
    if (clinicalData) return clinicalData
    const empty = createEmptyClinicalForm(professionalLicense, professionalLicense)
    setClinicalData(empty)
    return empty
  }

  const registerPatient = async (withHistory: boolean): Promise<string | null> => {
    const validationError = validatePatientForm(form)
    if (validationError) {
      setError(validationError)
      return null
    }

    const tier = accessTier(getStoredApiAuth()?.user)
    if (tier === 'none') {
      setError('Sin suscripción pagada no puede crear historias. Active la prueba gratuita o adquiera un plan.')
      return null
    }
    if (tier === 'trial' && (await db.patients.count()) >= 1) {
      setError(TRIAL_PATIENT_LIMIT_MESSAGE)
      return null
    }

    const existing = await db.patients.where('documentNumber').equals(form.documentNumber).first()
    if (existing?.id != null) {
      const resolvedConsent = resolveConsentMetadata()
      const routeId = String(existing.syncId || existing.id)
      const draft = mergeKioskIntakeIntoClinicalForm(
        existing as { anamnesis?: unknown },
        {
          ...ensureClinicalData(),
          valuationConsent: resolvedConsent ?? existing.valuationConsent ?? null,
        },
      )
      await db.patients.update(existing.id, {
        ...form,
        phone: toStoredInternationalPhone(form.phone),
        companionPhone: form.companionPhone?.trim()
          ? toStoredInternationalPhone(form.companionPhone)
          : form.companionPhone,
        kioskIntakeSignature: form.kioskIntakeSignature ?? existing.kioskIntakeSignature,
        valuationConsent: resolvedConsent ?? existing.valuationConsent,
        updatedAt: new Date().toISOString(),
      })
      if (withHistory) {
        const promoted = await promoteValuatedToFullHistory({
          patientRouteId: routeId,
          patientDexieId: existing.id,
          clinicalData: draft,
          odontogram,
          budgetAccepted: Boolean(resolvedConsent?.consentimientoValoracionAceptado),
          patient: existing as { anamnesis?: unknown; kioskIntakeSignature?: typeof form.kioskIntakeSignature },
        })
        if (!promoted.ok) {
          setError(promoted.reason || 'No se pudo pasar a historia completa.')
          return null
        }
        showToast(promoted.reason || 'Paciente unido y pasado a historia completa.')
        navigate(`/pacientes/${encodeURIComponent(routeId)}`, {
          state: { draftClinicalData: draft, resetHistoryView: true },
        })
      } else {
        await savePatientValuationDraft(routeId, draft)
        try {
          const { runClinicalSyncCycle } = await import('@/services/clinicalSyncService')
          await runClinicalSyncCycle()
        } catch {
          /* Dexie ya tiene la valoración */
        }
        showToast('La valoración quedó unida al paciente que ya estaba registrado.')
        navigate('/pacientes-valorados')
      }
      return routeId
    }

    const resolvedConsent = resolveConsentMetadata()
    const sello = selloAperturaPaciente()
    const id = await db.patients.add({
      ...form,
      phone: toStoredInternationalPhone(form.phone),
      companionPhone: form.companionPhone?.trim()
        ? toStoredInternationalPhone(form.companionPhone)
        : '',
      phase: withHistory ? 'TRATAMIENTO_ACEPTADO' : DEFAULT_PATIENT_PHASE,
      valuationOnly: !withHistory,
      valuationConsent: resolvedConsent ?? undefined,
      createdAt: sello.createdAt,
      updatedAt: sello.updatedAt,
    })

    const patientRouteId = String(id)

    await reassignPendingRdaToPatient(form.documentType, form.documentNumber, id)

    await audit({
      action: 'CREATE_PATIENT',
      resourceType: 'patient',
      resourceId: patientRouteId,
      details: `${form.documentType} ${form.documentNumber} — ${form.firstName} ${form.lastName}`,
    })

    if (resolvedConsent) {
      await recordValuationConsentAudit({
        user: user ?? null,
        resourceId: patientRouteId,
        metadata: resolvedConsent,
        patientLabel: `${form.documentType} ${form.documentNumber}`,
      })
    }

    await db.odontograms.add({
      ...odontogram,
      patientId: patientRouteId,
      updatedAt: new Date().toISOString(),
    })

    if (withHistory) {
      const draft = ensureClinicalData()
      navigate(`/pacientes/${patientRouteId}`, {
        state: {
          draftClinicalData: {
            ...draft,
            valuationConsent: resolvedConsent,
          },
          resetHistoryView: true,
        },
      })
    } else {
      const draft = ensureClinicalData()
      const valuationDraft = {
        ...draft,
        valuationConsent: resolvedConsent,
      }
      await savePatientValuationDraft(patientRouteId, valuationDraft)
      showToast('Paciente guardado en Pacientes Valorados.')
      navigate('/pacientes-valorados')
    }

    return patientRouteId
  }

  const handleSubmitWithHistory = async () => {
    setError('')
    setSaving(true)
    try {
      ensureClinicalData()
      await registerPatient(true)
    } catch {
      setError('Error al guardar el paciente y la historia.')
    } finally {
      setSaving(false)
    }
  }

  const handleSubmitDatosOnly = async () => {
    setError('')
    setSaving(true)
    try {
      await registerPatient(false)
    } catch {
      setError('Error al guardar el paciente.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto max-w-5xl">
      <div className="print:hidden">
        <h1 className="mb-2 text-2xl font-bold text-slate-900">Nuevo Paciente</h1>
        <p className="mb-4 text-sm text-slate-500">
          Complete en un solo formulario los datos del paciente y la valoración rápida antes de abrir
          la historia clínica detallada.
        </p>
        <HistoriaCreadaEn pendiente className="mb-6" />

        {error && (
          <div className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
        )}
      </div>

      {clinicalData && (
        <RapidValuationForm
          patientData={form}
          onPatientDataChange={(data) => {
            setForm(data)
            resetValuationProgress()
          }}
          initialData={clinicalData}
          onChange={(data) => {
            setClinicalData(data)
            resetValuationProgress()
          }}
          consentAccepted={consentAccepted}
          onConsentAcceptedChange={(accepted) => {
            setConsentAccepted(accepted)
            if (!accepted) {
              setConsentMetadata(null)
            }
          }}
          consentRecordedAt={consentMetadata?.consentimientoTimestamp ?? null}
          disabled={false}
          replaceBudgetWithQuick
        />
      )}

      <div className="sticky bottom-4 mt-6 flex flex-wrap gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-lg print:hidden">
        <button
          type="button"
          onClick={handleSubmitWithHistory}
          disabled={saving}
          className="btn-primary"
        >
          {saving ? 'Guardando...' : 'Pasar a Historia Completa'}
        </button>
        <button
          type="button"
          onClick={handleSubmitDatosOnly}
          disabled={saving}
          className="btn-secondary"
        >
          {saving ? 'Guardando...' : 'Solo Valoración (Registrar Solo Datos)'}
        </button>
        <button
          type="button"
          onClick={() => navigate('/app')}
          className="btn-secondary"
        >
          Cancelar
        </button>
      </div>

      <Toast message={toastMessage} onDismiss={clearToast} />
    </div>
  )
}
