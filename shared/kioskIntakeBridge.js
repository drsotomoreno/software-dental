/**
 * Puente entre el intake de tableta y la ficha clínica.
 * La tableta guarda 4 sí/no y la firma aparte del formulario de anamnesis.
 * Si eso no se copia, la historia abre en blanco y «Pasar a Historia Completa»
 * descarta lo que el odontólogo ya escribió.
 */

import { anamnesisHasContent } from './clinicalRecordGuard.js'

const PLACEHOLDER_KEYS = new Set(['nuevo-paciente', 'identificacion:nuevo-paciente', 'draft'])

export function isPlaceholderPatientKey(value) {
  const key = String(value || '').trim().toLowerCase()
  if (!key) return true
  if (PLACEHOLDER_KEYS.has(key)) return true
  return key.startsWith('identificacion:nuevo')
}

export function isTabletAnamnesis(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return (
    'hasDiabetes' in value ||
    'hasHypertension' in value ||
    'takesAnticoagulants' in value ||
    'allergicToMedication' in value
  )
}

function asBool(value) {
  if (value === true || value === false) return value
  return null
}

/**
 * Copia las respuestas de la tableta sobre la anamnesis clínica.
 * Un «no» explícito marca «no reporta» solo si ese campo sigue vacío.
 * No borra motivo de consulta, texto libre ni enfermedades ya escritas.
 */
export function tabletAnswersToAnamnesis(current, answers) {
  const base = current && typeof current === 'object' && !Array.isArray(current) ? { ...current } : {}
  const flags = answers && typeof answers === 'object' ? answers : {}
  const diseases = new Set(Array.isArray(base.systemicDiseases) ? base.systemicDiseases : [])
  const medications = new Set(Array.isArray(base.criticalMedications) ? base.criticalMedications : [])
  const allergies = {
    medications: '',
    anesthesia: '',
    other: '',
    ...(base.allergies && typeof base.allergies === 'object' ? base.allergies : {}),
  }

  const diabetes = asBool(flags.hasDiabetes)
  const hypertension = asBool(flags.hasHypertension)
  const anticoagulants = asBool(flags.takesAnticoagulants)
  const allergic = asBool(flags.allergicToMedication)

  if (hypertension === true) diseases.add('Hipertensión arterial')
  if (diabetes === true) diseases.add('Diabetes mellitus')
  if (anticoagulants === true) {
    medications.add('Anticoagulantes o antiagregantes plaquetarios')
  }

  let allergiesNoReporta = Boolean(base.allergiesNoReporta)
  if (allergic === true) {
    if (!String(allergies.medications || '').trim()) allergies.medications = 'Reportada en tableta'
    allergiesNoReporta = false
  } else if (allergic === false && !String(allergies.medications || '').trim()) {
    allergiesNoReporta = true
  }

  let systemicDiseasesNoReporta = Boolean(base.systemicDiseasesNoReporta)
  if (hypertension === true || diabetes === true) systemicDiseasesNoReporta = false
  else if (hypertension === false && diabetes === false && diseases.size === 0) {
    systemicDiseasesNoReporta = true
  }

  let currentMedicationsNoReporta = Boolean(base.currentMedicationsNoReporta)
  if (anticoagulants === true) currentMedicationsNoReporta = false
  else if (
    anticoagulants === false &&
    medications.size === 0 &&
    !String(base.currentMedications || '').trim()
  ) {
    currentMedicationsNoReporta = true
  }

  return {
    ...base,
    allergies,
    allergiesNoReporta,
    systemicDiseases: [...diseases],
    systemicDiseasesNoReporta,
    criticalMedications: [...medications],
    currentMedicationsNoReporta,
  }
}

/**
 * Si la ficha clínica aún no tiene anamnesis, copia las respuestas de la tableta.
 * No pisa un motivo, una alergia o un «no reporta» que el odontólogo ya guardó.
 */
export function mergeKioskIntakeIntoClinicalForm(patient, form) {
  if (!form || typeof form !== 'object') return form
  const source = patient && typeof patient === 'object' ? patient.anamnesis : null
  if (!isTabletAnamnesis(source)) return form
  if (anamnesisHasContent(form.anamnesis)) return form
  return { ...form, anamnesis: tabletAnswersToAnamnesis(form.anamnesis, source) }
}

export function buildKioskIntakeSignature({ signature, datos, signedAt }) {
  const url = String(signature || '').trim()
  if (!url) return null
  const basics = datos && typeof datos === 'object' ? datos : {}
  const guardianName = String(basics.guardianName || '').trim()
  const guardianDocument = String(basics.guardianDocument || '').trim()
  const minor = basics.esMenorDeEdad === true && Boolean(guardianName)
  const patientName = [basics.firstName, basics.lastName].filter(Boolean).join(' ').trim()
  return {
    patientSignatureDataUrl: url,
    signedAt: signedAt || new Date().toISOString(),
    signerName: minor ? guardianName : patientName,
    signerDocument: minor
      ? guardianDocument
      : String(basics.documentNumber || '').trim(),
    signerIsGuardian: minor,
  }
}
