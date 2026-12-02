/**
 * La historia clínica firmada es un documento legal (Ley 527 / Res. 1995 de 1999).
 * Una copia más nueva, vacía o sin firma no puede reemplazarla: ni en el
 * servidor, ni al bajar el snapshot, ni al autoguardar el formulario.
 */

import { generalBudgetHasContent } from './clinicalBudgetMerge.js'
import { paymentControlHasContent } from './paymentControlMerge.js'
import { clinicalRevisionOf } from './clinicalRevision.js'
import {
  clinicalSealsEqual,
  evolutionSealsEqual,
  mergeEvolutionAdminSidecar,
  recordHasSignedAt,
} from './clinicalSeal.js'
import { mergeConsentRecords } from './consentRecords.js'

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function unwrapClinicalPayload(record) {
  if (!record || typeof record !== 'object') return {}
  const payload = record.payload
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) return payload
  return record
}

function stampOf(record) {
  if (!record || typeof record !== 'object') return 0
  const data = unwrapClinicalPayload(record)
  const deleted = Date.parse(record.deletedAt || data.deletedAt || '') || 0
  const updated =
    Date.parse(record.updatedAt || data.updatedAt || data.signedAt || data.createdAt || '') || 0
  return Math.max(deleted, updated)
}

function evolutionNoteIsSigned(note) {
  if (!note || typeof note !== 'object') return false
  return note.isLocked === true || Boolean(text(note.signedAt) && text(note.contentHash))
}

/**
 * Res. 1995/1999: la evolución es de autoría exclusiva del profesional.
 * Elimina firmas de paciente legadas del folio (no aplica a consentimientos).
 */
export function stripEvolutionPatientSignature(note) {
  if (!note || typeof note !== 'object') return note
  if (!('patientSignatureDataUrl' in note) && !('patientSignatureMeta' in note)) return note
  const next = { ...note }
  delete next.patientSignatureDataUrl
  delete next.patientSignatureMeta
  return next
}

export function stripEvolutionNotesPatientSignatures(notes) {
  if (!Array.isArray(notes)) return notes
  let changed = false
  const next = notes.map((note) => {
    const cleaned = stripEvolutionPatientSignature(note)
    if (cleaned !== note) changed = true
    return cleaned
  })
  return changed ? next : notes
}

/** Limpia firmas de paciente en payloads clínicos / borradores del sync. */
export function stripClinicalPayloadEvolutionPatientSignatures(payload) {
  if (!payload || typeof payload !== 'object') return payload
  let changed = false
  const next = { ...payload }

  if (Array.isArray(next.evolutionNotes)) {
    const evolutionNotes = stripEvolutionNotesPatientSignatures(next.evolutionNotes)
    if (evolutionNotes !== next.evolutionNotes) {
      next.evolutionNotes = evolutionNotes
      changed = true
    }
  }

  for (const key of ['clinicalDraft', 'valuationDraft']) {
    const draft = next[key]
    if (!draft || typeof draft !== 'object' || !Array.isArray(draft.evolutionNotes)) continue
    const evolutionNotes = stripEvolutionNotesPatientSignatures(draft.evolutionNotes)
    if (evolutionNotes === draft.evolutionNotes) continue
    next[key] = { ...draft, evolutionNotes }
    changed = true
  }

  return changed ? next : payload
}

/**
 * Une las notas. Un formulario vacío no borra las que ya existen, y una nota
 * firmada conserva su cuerpo (la metadata RIPS sí puede actualizarse).
 */
export function mergeSignedEvolutionNotes(baseNotes, incomingNotes) {
  const cleanedIncoming = stripEvolutionNotesPatientSignatures(incomingNotes)
  const cleanedBase = stripEvolutionNotesPatientSignatures(baseNotes)
  if (!evolutionNotesHaveContent(cleanedIncoming)) {
    return Array.isArray(cleanedBase) ? cleanedBase : cleanedIncoming
  }
  if (!Array.isArray(cleanedBase) || cleanedBase.length === 0) return cleanedIncoming
  const noteKey = (note) => {
    if (note?.id) return `id:${note.id}`
    const date = String(note?.date || note?.createdAt || '')
    const procedure = String(note?.procedure || '')
    const body = String(note?.clinicalNote || note?.note || '').slice(0, 120)
    return `fp:${date}|${procedure}|${body}`
  }
  const merged = new Map(
    cleanedBase.filter((note) => note && noteKey(note) !== 'fp:||').map((note) => [noteKey(note), note]),
  )
  for (const note of cleanedIncoming) {
    if (!note || noteKey(note) === 'fp:||') continue
    const key = noteKey(note)
    const previous = merged.get(key)
    if (!previous) {
      merged.set(key, note)
      continue
    }
    if (!evolutionNoteIsSigned(previous)) {
      merged.set(key, note)
      continue
    }
    // Sello real: si el núcleo clínico cambió, se conserva la firma del servidor
    // y solo se admite sidecar administrativo (RIPS / pago / workflow).
    if (!evolutionSealsEqual(previous, note)) {
      merged.set(key, mergeEvolutionAdminSidecar(previous, note))
      continue
    }
    merged.set(key, mergeEvolutionAdminSidecar(previous, note))
  }
  return preserveEvolutionWorkflowStatus(cleanedBase, [...merged.values()])
}

/**
 * Una evolución ya cerrada para RIPS no vuelve a borrador porque un
 * autoguardado traiga la nota sin `workflowStatus`.
 * @param {unknown} existing
 * @param {unknown} incoming
 */
export function preserveEvolutionWorkflowStatus(existing, incoming) {
  if (!Array.isArray(incoming)) return incoming
  const closed = new Set(
    (Array.isArray(existing) ? existing : [])
      .filter((note) => note && note.workflowStatus === 'CLOSED' && note.id)
      .map((note) => note.id),
  )
  if (closed.size === 0) return incoming
  return incoming.map((note) => {
    if (!note || !closed.has(note.id) || note.workflowStatus === 'CLOSED') return note
    return { ...note, workflowStatus: 'CLOSED' }
  })
}

export function evolutionNotesHaveContent(notes) {
  if (!Array.isArray(notes)) return false
  return notes.some((note) => {
    if (!note || typeof note !== 'object') return false
    if (evolutionNoteIsSigned(note)) return true
    return Boolean(
      text(note.procedure) ||
        text(note.clinicalNote) ||
        text(note.serviceName) ||
        text(note.prescriptions) ||
        text(note.anesthesia?.type),
    )
  })
}

export function anamnesisHasContent(anamnesis) {
  if (!anamnesis || typeof anamnesis !== 'object') return false
  if (
    text(anamnesis.chiefComplaint) ||
    text(anamnesis.currentIllness) ||
    text(anamnesis.dentalHistory) ||
    text(anamnesis.familyHistory) ||
    text(anamnesis.currentMedications) ||
    text(anamnesis.systemicDiseasesOther)
  ) {
    return true
  }
  if (Array.isArray(anamnesis.systemicDiseases) && anamnesis.systemicDiseases.length > 0) return true
  if (Array.isArray(anamnesis.criticalMedications) && anamnesis.criticalMedications.length > 0) {
    return true
  }
  const allergies = anamnesis.allergies
  if (
    allergies &&
    (text(allergies.medications) || text(allergies.anesthesia) || text(allergies.other))
  ) {
    return true
  }
  return Boolean(
    anamnesis.allergiesNoReporta ||
      anamnesis.systemicDiseasesNoReporta ||
      anamnesis.currentMedicationsNoReporta ||
      anamnesis.dentalHistoryNoReporta ||
      anamnesis.familyHistoryNoReporta,
  )
}

export function stomatologicalExamHasContent(exam) {
  if (!exam || typeof exam !== 'object') return false
  const vital = exam.vitalSigns
  if (
    vital &&
    (vital.systolicPressure != null ||
      vital.diastolicPressure != null ||
      vital.heartRate != null ||
      text(vital.notes))
  ) {
    return true
  }
  const atm = exam.atm
  if (atm && (atm.isNormal || text(atm.clicks) || text(atm.pain) || text(atm.deviation) || text(atm.notes))) {
    return true
  }
  const soft = exam.softTissues
  if (soft && typeof soft === 'object') {
    for (const field of Object.values(soft)) {
      if (field && (field.isNormal || text(field.description) || text(field.notes))) return true
    }
  }
  const occlusion = exam.occlusion
  if (
    occlusion &&
    (occlusion.isNormal || occlusion.crossbite || occlusion.openbite || occlusion.deepBite || text(occlusion.notes))
  ) {
    return true
  }
  if (occlusion) {
    for (const key of ['molarRight', 'molarLeft', 'canineLeft', 'canineRight']) {
      const value = text(occlusion[key])
      if (value && value !== 'no_evaluado') return true
    }
  }
  const perio = exam.periodontium
  if (perio && (perio.isNormal || text(perio.notes))) return true
  if (
    perio?.plaqueCalculus &&
    (text(perio.plaqueCalculus.hygiene) || text(perio.plaqueCalculus.calculusPresent))
  ) {
    return true
  }
  const findings = exam.findingCie10
  return Boolean(findings && typeof findings === 'object' && Object.keys(findings).length > 0)
}

export function informedConsentHasContent(consent) {
  if (!consent || typeof consent !== 'object') return false
  if (consent.textAccepted === true) return true
  if (Array.isArray(consent.selectedConsentIds) && consent.selectedConsentIds.length > 0) return true
  return Boolean(
    text(consent.patientSignatureDataUrl) ||
      text(consent.professionalSignatureDataUrl) ||
      text(consent.signedAt),
  )
}

/** Consentimientos individuales (arreglo nuevo) o legado unificado. */
export function informedConsentsHaveContent(form) {
  if (!form || typeof form !== 'object') return false
  if (Array.isArray(form.informedConsents) && form.informedConsents.length > 0) {
    return form.informedConsents.some(
      (item) =>
        item &&
        typeof item === 'object' &&
        (text(item.status) === 'signed' ||
          text(item.status) === 'revoked' ||
          text(item.renderedTextSnapshot) ||
          text(item.patientSignatureDataUrl) ||
          text(item.professionalSignatureDataUrl)),
    )
  }
  return informedConsentHasContent(form.informedConsent)
}

export function treatmentPlanHasContent(plan) {
  return (
    Array.isArray(plan) &&
    plan.some((item) => text(item?.procedure) || text(item?.notes) || text(item?.cupsCode))
  )
}

const ANNEX_EMPTY = new Set([
  '',
  '0',
  'no_evaluado',
  'sano',
  'presente',
  'pendiente',
  'no aplica',
  'sin_preparar',
  'valor_cero',
])

/** Textos que trae la plantilla periodontal nueva. No son hallazgos del paciente. */
const ANNEX_TEMPLATE_TEXT = new Set([
  'instruccion de higiene oral, control de placa, rar',
  'instrucción de higiene oral, control de placa, rar',
  'cirugia periodontal / regenerativa',
  'cirugía periodontal / regenerativa',
  'soporte periodontal (mantenimiento)',
])

function annexNodeHasContent(value, depth) {
  if (value == null || depth > 7) return false
  if (typeof value === 'boolean') return value === true
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    return (
      normalized.length > 0 &&
      !ANNEX_EMPTY.has(normalized) &&
      !ANNEX_TEMPLATE_TEXT.has(normalized)
    )
  }
  if (Array.isArray(value)) return value.some((item) => annexNodeHasContent(item, depth + 1))
  if (typeof value === 'object') {
    return Object.entries(value).some(([key, child]) => {
      if (key === 'id' || key === 'color' || key === 'number') return false
      return annexNodeHasContent(child, depth + 1)
    })
  }
  return false
}

export function specializedAnnexesHaveContent(annexes) {
  return annexNodeHasContent(annexes, 0)
}

/** Presupuesto de especialidad con montos reales (un `active` vacío no cuenta). */
function specialtyBudgetHasContent(budget) {
  if (!budget || typeof budget !== 'object') return false
  const lines = [
    budget.initialInstallment,
    budget.controls,
    budget.retainers,
    budget.implantPlacement,
    budget.prosthetics,
  ]
  return lines.some(
    (line) =>
      line &&
      Math.max(0, Number(line.quantity) || 0) * Math.max(0, Number(line.unitPrice) || 0) > 0,
  )
}

/** Contenido clínico real. La cédula del profesional o un formulario vacío no cuentan. */
export function clinicalFormHasContent(form) {
  if (!form || typeof form !== 'object') return false
  if (anamnesisHasContent(form.anamnesis)) return true
  if (stomatologicalExamHasContent(form.stomatologicalExam)) return true
  if (Array.isArray(form.diagnoses) && form.diagnoses.length > 0) return true
  if (Array.isArray(form.diagnosticChart?.entries) && form.diagnosticChart.entries.length > 0) {
    return true
  }
  if (text(form.findings) || text(form.diagnosisNotes) || text(form.treatmentPlanNotes)) return true
  if (treatmentPlanHasContent(form.treatmentPlan)) return true
  if (evolutionNotesHaveContent(form.evolutionNotes)) return true
  if (informedConsentsHaveContent(form)) return true
  if (form.valuationConsent?.consentimientoValoracionAceptado) return true
  if (Array.isArray(form.budgetItems) && form.budgetItems.some((item) => text(item?.procedure))) {
    return true
  }
  if (specialtyBudgetHasContent(form.orthodonticsBudget)) return true
  if (specialtyBudgetHasContent(form.dentalImplantsBudget)) return true
  if (paymentControlHasContent(form)) return true
  return specializedAnnexesHaveContent(form.specializedAnnexes)
}

/** Qué tan completa está la historia. Sirve para no abrir una copia vacía si la firmada sigue guardada. */
export function clinicalDocumentRichness(record) {
  const data = unwrapClinicalPayload(record)
  const forms = [data, data.clinicalDraft, data.valuationDraft].filter(
    (form) => form && typeof form === 'object',
  )
  let score = 0
  for (const form of forms) {
    if (anamnesisHasContent(form.anamnesis)) score += 5
    if (stomatologicalExamHasContent(form.stomatologicalExam)) score += 3
    if (Array.isArray(form.diagnoses) && form.diagnoses.length > 0) score += 3
    if (text(form.findings) || text(form.diagnosisNotes)) score += 1
    if (treatmentPlanHasContent(form.treatmentPlan)) score += 2
    if (informedConsentsHaveContent(form)) score += 2
    if (evolutionNotesHaveContent(form.evolutionNotes)) score += 4
    if (specializedAnnexesHaveContent(form.specializedAnnexes)) score += 2
    if (
      Array.isArray(form.budgetItems) &&
      form.budgetItems.some((item) => text(item?.procedure))
    ) {
      score += 5
    }
    if (specialtyBudgetHasContent(form.orthodonticsBudget)) score += 4
    if (specialtyBudgetHasContent(form.dentalImplantsBudget)) score += 3
    if (paymentControlHasContent(form)) score += 5
  }
  return score
}

export function clinicalBodyHasContent(record) {
  const data = unwrapClinicalPayload(record)
  if (clinicalFormHasContent(data)) return true
  if (clinicalFormHasContent(data.clinicalDraft)) return true
  if (clinicalFormHasContent(data.valuationDraft)) return true
  return evolutionNotesHaveContent(data.evolutionNotes)
}

function formIsSigned(form) {
  if (!form || typeof form !== 'object') return false
  if (form.isLocked === true && text(form.signedAt)) return true
  if (form.isSigned === true && text(form.signedAt)) return true
  if (text(form.signedAt) && text(form.contentHash)) return true
  const signature = form.treatingDentistSignature
  if (signature && text(signature.signedAt) && text(signature.signatureDataUrl)) return true
  const notes = Array.isArray(form.evolutionNotes) ? form.evolutionNotes : []
  return notes.some(evolutionNoteIsSigned)
}

/** Firma del tratante, cierre RIPS o una evolución ya firmada. */
export function isSignedClinicalDocument(record) {
  const data = unwrapClinicalPayload(record)
  if (formIsSigned(data) || formIsSigned(data.clinicalDraft) || formIsSigned(data.valuationDraft)) {
    return true
  }
  return evolutionNotesHaveContent(data.evolutionNotes) && (data.evolutionNotes ?? []).some(evolutionNoteIsSigned)
}

export function isBlankClinicalShell(record) {
  return !clinicalBodyHasContent(record)
}

/**
 * El autoguardado de un formulario todavía vacío no puede borrar la historia
 * que ya estaba en el dispositivo.
 */
export function shouldPersistClinicalDraft(existing, incoming) {
  if (!existing) return true
  if (clinicalBodyHasContent(existing) && isBlankClinicalShell(incoming)) return false
  return true
}

function populatedArray(value) {
  return Array.isArray(value) && value.length > 0 ? value : null
}

/**
 * Un autoguardado a medias (ficha aún no hidratada) no puede vaciar
 * diagnósticos, plan, presupuesto ni anamnesis que ya estaban guardados.
 * Borrar un ítem suelto sigue permitido: solo se restaura la sección si
 * la copia entrante la deja en blanco.
 */
/** La copia entrante deja en blanco una sección que la guardada ya tenía. */
export function formDropsPopulatedSections(kept, incoming) {
  if (!kept || typeof kept !== 'object') return false
  if (!incoming || typeof incoming !== 'object') return true
  for (const key of ['diagnoses', 'treatmentPlan', 'budgetItems', 'evolutionNotes']) {
    if (populatedArray(kept[key]) && !populatedArray(incoming[key])) return true
  }
  if (
    populatedArray(kept.diagnosticChart?.entries) &&
    !populatedArray(incoming.diagnosticChart?.entries)
  ) {
    return true
  }
  if (anamnesisHasContent(kept.anamnesis) && !anamnesisHasContent(incoming.anamnesis)) return true
  if (
    stomatologicalExamHasContent(kept.stomatologicalExam) &&
    !stomatologicalExamHasContent(incoming.stomatologicalExam)
  ) {
    return true
  }
  if (text(kept.findings) && !text(incoming.findings)) return true
  if (text(kept.diagnosisNotes) && !text(incoming.diagnosisNotes)) return true
  if (text(kept.treatmentPlanNotes) && !text(incoming.treatmentPlanNotes)) return true
  return false
}

export function preservePopulatedClinicalSections(existing, incoming) {
  if (!existing || typeof existing !== 'object') return incoming
  if (!incoming || typeof incoming !== 'object') return existing
  if (!formDropsPopulatedSections(existing, incoming)) return incoming
  const next = { ...incoming }

  for (const key of ['diagnoses', 'treatmentPlan', 'budgetItems', 'evolutionNotes']) {
    const kept = populatedArray(existing[key])
    if (kept && !populatedArray(next[key])) next[key] = kept
  }

  const keptEntries = populatedArray(existing.diagnosticChart?.entries)
  if (keptEntries && !populatedArray(next.diagnosticChart?.entries)) {
    next.diagnosticChart = existing.diagnosticChart
  }
  if (anamnesisHasContent(existing.anamnesis) && !anamnesisHasContent(next.anamnesis)) {
    next.anamnesis = existing.anamnesis
  }
  if (
    stomatologicalExamHasContent(existing.stomatologicalExam) &&
    !stomatologicalExamHasContent(next.stomatologicalExam)
  ) {
    next.stomatologicalExam = existing.stomatologicalExam
  }
  if (text(existing.findings) && !text(next.findings)) next.findings = existing.findings
  if (text(existing.diagnosisNotes) && !text(next.diagnosisNotes)) {
    next.diagnosisNotes = existing.diagnosisNotes
  }
  if (text(existing.treatmentPlanNotes) && !text(next.treatmentPlanNotes)) {
    next.treatmentPlanNotes = existing.treatmentPlanNotes
  }
  return next
}

/**
 * Decide si la copia entrante puede sustituir a la guardada.
 * Una historia firmada o con contenido gana siempre sobre una copia en blanco,
 * aunque la copia en blanco tenga `updatedAt` posterior.
 */
function clinicalFormsOf(record) {
  const data = unwrapClinicalPayload(record)
  return [data, data.clinicalDraft, data.valuationDraft].filter(
    (form) => form && typeof form === 'object',
  )
}

function anyClinicalForm(record, predicate) {
  return clinicalFormsOf(record).some((form) => predicate(form))
}

const CLINICAL_SECTION_CHECKS = [
  (form) => anamnesisHasContent(form.anamnesis),
  (form) => stomatologicalExamHasContent(form.stomatologicalExam),
  (form) => Array.isArray(form.diagnoses) && form.diagnoses.length > 0,
  (form) => treatmentPlanHasContent(form.treatmentPlan),
  (form) => evolutionNotesHaveContent(form.evolutionNotes),
  (form) => text(form.findings) || text(form.diagnosisNotes) || text(form.treatmentPlanNotes),
  (form) => generalBudgetHasContent(form),
  (form) => specialtyBudgetHasContent(form.orthodonticsBudget),
  (form) => specialtyBudgetHasContent(form.dentalImplantsBudget),
  (form) => paymentControlHasContent(form),
  (form) => informedConsentsHaveContent(form),
]

/** Una copia más nueva no puede dejar atrás secciones que la guardada sí tiene. */
function dropsClinicalSections(prev, next) {
  return CLINICAL_SECTION_CHECKS.some(
    (hasSection) => anyClinicalForm(prev, hasSection) && !anyClinicalForm(next, hasSection),
  )
}

/** La copia entrante trae anamnesis, examen, diagnóstico, plan o evolución que faltaba. */
function gainsClinicalSections(prev, next) {
  return CLINICAL_SECTION_CHECKS.some(
    (hasSection) => !anyClinicalForm(prev, hasSection) && anyClinicalForm(next, hasSection),
  )
}

export function shouldReplaceClinicalDocument(prev, next) {
  if (!prev) return true
  if (!next) return false

  const prevSigned = isSignedClinicalDocument(prev) || recordHasSignedAt(prev)
  const nextSigned = isSignedClinicalDocument(next) || recordHasSignedAt(next)
  const prevBody = clinicalBodyHasContent(prev)
  const nextBody = clinicalBodyHasContent(next)
  const prevHash = text(unwrapClinicalPayload(prev).contentHash)
  const nextHash = text(unwrapClinicalPayload(next).contentHash)
  const prevRev = clinicalRevisionOf(prev)
  const nextRev = clinicalRevisionOf(next)

  // Sello criptográfico recalculado en servidor/cliente (no confiar en contentHash).
  // Debe ir antes de LWW / “gana secciones”: el núcleo firmado es inmutable.
  if (prevSigned && recordHasSignedAt(prev) && !clinicalSealsEqual(prev, next)) {
    return false
  }

  if (prevBody && !nextBody) return false
  if (!prevBody && nextBody) return true

  // Revisión más alta no puede pisar si deja secciones y la ficha queda más pobre.
  // Un borrado intencional de un ítem (misma riqueza o mayor) sí pasa.
  if (nextRev > prevRev) {
    const dropped = dropsClinicalSections(prev, next)
    const richerPrev = clinicalDocumentRichness(prev) > clinicalDocumentRichness(next)
    if (dropped && richerPrev) return false
    return true
  }
  if (prevRev > nextRev) return false

  if (dropsClinicalSections(prev, next)) return false
  if (gainsClinicalSections(prev, next)) return true

  if (prevSigned && !nextSigned) return false
  if (!prevSigned && nextSigned) return true

  if (prevSigned && nextSigned && prevHash && nextHash && prevHash !== nextHash) return false
  return stampOf(next) >= stampOf(prev)
}

/**
 * Cuando el sello clínico impide reemplazar, aún se pueden fusionar
 * abonos y sidecar RIPS sobre la copia sellada del servidor.
 */
export function mergeAdministrativeClinicalFields(sealedPrev, incoming) {
  if (!sealedPrev) return incoming
  if (!incoming) return sealedPrev
  const prevData = unwrapClinicalPayload(sealedPrev)
  const nextData = unwrapClinicalPayload(incoming)
  const mergedNotes = mergeSignedEvolutionNotes(prevData.evolutionNotes, nextData.evolutionNotes)
  const patch = {
    ...prevData,
    evolutionNotes: mergedNotes,
  }
  if (prevData.clinicalDraft || nextData.clinicalDraft) {
    const base = prevData.clinicalDraft || {}
    const inc = nextData.clinicalDraft || {}
    patch.clinicalDraft = {
      ...base,
      ...inc,
      ...base,
      evolutionNotes: mergeSignedEvolutionNotes(base.evolutionNotes, inc.evolutionNotes),
      anamnesis: base.anamnesis,
      stomatologicalExam: base.stomatologicalExam,
      diagnoses: base.diagnoses,
      findings: base.findings,
      treatmentPlan: base.treatmentPlan,
      informedConsent: base.informedConsent,
      informedConsents: mergeConsentRecords(base.informedConsents, inc.informedConsents),
      treatingDentistSignature: base.treatingDentistSignature,
      signedAt: base.signedAt,
      contentHash: base.contentHash,
      isLocked: base.isLocked,
      isSigned: base.isSigned,
    }
  }
  if (sealedPrev.payload && typeof sealedPrev.payload === 'object') {
    return {
      ...sealedPrev,
      payload: { ...sealedPrev.payload, ...patch, ...prevData, evolutionNotes: mergedNotes },
    }
  }
  return { ...sealedPrev, ...patch, evolutionNotes: mergedNotes }
}
