import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withPgClient } from './durableStore.js'
import { splitSqlStatements } from './consultasRepository.js'
import { saveKioskIntake } from './kiosk.service.js'
import { offloadSignaturesInPayload } from './signatureDriveService.js'
import { isSignatureDriveRef } from '../../shared/signatureDriveRef.js'
import { isPlaceholderPatientKey } from '../../shared/kioskIntakeBridge.js'

const MIGRATION_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../db/migrations/20261030180000_kiosk_signatures.sql',
)

const ACTION_TYPES = new Set(['INTAKE', 'EVOLUTION', 'CONSENT', 'PLAN'])
const MINOR_DOCUMENT_TYPES = new Set(['TI', 'RC'])

const EVOLUTION_PATIENT_SIGNATURE_MESSAGE =
  'La nota de evolución es de autoría exclusiva del odontólogo (Resolución 1995 de 1999). La tableta no puede registrar la firma del paciente ni del acudiente.'

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function guardianFields(form) {
  const datos = asRecord(form.datosBasicos)
  return {
    name: String(form.guardianName || datos.guardianName || '').trim(),
    document: String(form.guardianDocument || datos.guardianDocument || '').trim(),
  }
}

/** TI y registro civil identifican a un menor. El flag explícito también. */
export function kioskFormRequiresGuardian(documentType, formData) {
  const type = normalizeKioskActionType(documentType)
  if (type !== 'INTAKE' && type !== 'CONSENT' && type !== 'PLAN') return false
  const form = asRecord(formData)
  const datos = asRecord(form.datosBasicos)
  if (form.esMenorDeEdad === true || datos.esMenorDeEdad === true) return true
  const docType = String(datos.documentType || form.documentType || '').trim().toUpperCase()
  return MINOR_DOCUMENT_TYPES.has(docType)
}

/**
 * INTAKE, CONSENT y PLAN admiten firma del paciente o, si es menor, del acudiente.
 * EVOLUTION nunca admite firma en la tableta.
 */
export function assertKioskPatientSignatureAllowed({ documentType, formData }) {
  const type = normalizeKioskActionType(documentType)
  if (!type) {
    const error = new Error('documentType inválido.')
    error.status = 400
    throw error
  }
  if (type === 'EVOLUTION') {
    const error = new Error(EVOLUTION_PATIENT_SIGNATURE_MESSAGE)
    error.status = 403
    error.code = 'EVOLUTION_PATIENT_SIGNATURE_FORBIDDEN'
    throw error
  }
  if (kioskFormRequiresGuardian(type, formData)) {
    const guardian = guardianFields(asRecord(formData))
    if (!guardian.name || !guardian.document) {
      const error = new Error(
        'El paciente es menor de 18 años. Debe firmar el acudiente o representante legal, con nombre y cédula.',
      )
      error.status = 400
      error.code = 'GUARDIAN_REQUIRED'
      throw error
    }
  }
}

const SQL_INSERT = `
  INSERT INTO kiosk_signatures (
    id, clinic_id, document_type, document_id, patient_id,
    title, content_text, signature_base64, form_data
  ) VALUES (
    $1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::jsonb
  )
  RETURNING id, clinic_id, document_type, document_id, patient_id, created_at
`

let schemaReady = null

export async function ensureKioskSignaturesSchema() {
  if (!schemaReady) {
    schemaReady = withPgClient(async (client) => {
      const sql = await readFile(MIGRATION_FILE, 'utf8')
      for (const statement of splitSqlStatements(sql)) {
        await client.query(statement)
      }
    }).catch((error) => {
      schemaReady = null
      throw error
    })
  }
  return schemaReady
}

export function normalizeKioskActionType(value) {
  const type = String(value || '').trim().toUpperCase()
  return ACTION_TYPES.has(type) ? type : null
}

/**
 * Guarda la firma de la tableta.
 * INTAKE también crea/actualiza el paciente vía saveKioskIntake cuando hay datos básicos.
 */
export async function saveKioskSignature({
  clinicId,
  documentType,
  documentId,
  patientId,
  title,
  contentText,
  signatureBase64,
  formData,
}) {
  const canonicalClinicId = String(clinicId || '').trim()
  const type = normalizeKioskActionType(documentType)
  const signature = String(signatureBase64 || '').trim()

  if (!canonicalClinicId) {
    const error = new Error('clinicId es requerido.')
    error.status = 400
    throw error
  }
  assertKioskPatientSignatureAllowed({ documentType: type, formData })
  if (!signature.startsWith('data:image/') && !isSignatureDriveRef(signature)) {
    const error = new Error('signatureBase64 inválida.')
    error.status = 400
    throw error
  }

  let storedSignature = signature
  let storedForm = formData && typeof formData === 'object' && !Array.isArray(formData) ? formData : {}
  if (signature.startsWith('data:image/')) {
    try {
      const offloaded = await offloadSignaturesInPayload(
        { signatureBase64: signature, formData: storedForm },
        { clinicId: canonicalClinicId, budgetMs: 5_000 },
      )
      storedSignature = String(offloaded.payload?.signatureBase64 || signature)
      storedForm =
        offloaded.payload?.formData && typeof offloaded.payload.formData === 'object'
          ? offloaded.payload.formData
          : storedForm
      if (offloaded.payload?.signatureDrive) {
        storedForm = { ...storedForm, signatureDrive: offloaded.payload.signatureDrive }
      }
    } catch (error) {
      console.warn(
        '[Kiosco] Drive no recibió la firma; se guarda el base64:',
        error instanceof Error ? error.message : error,
      )
    }
  }

  await ensureKioskSignaturesSchema()

  let intakeResult = null

  if (type === 'INTAKE' && storedForm.datosBasicos) {
    intakeResult = await saveKioskIntake({
      clinicId: canonicalClinicId,
      datosBasicos: storedForm.datosBasicos,
      anamnesis: storedForm.anamnesis || {},
      signatureBase64: storedSignature,
    })
  }

  const id = randomUUID()
  const linkedSyncId = intakeResult?.syncId || null
  // documentId se conserva: la pantalla que espera la tableta escucha `identificacion:nuevo-paciente`.
  // patientId placeholder no es la ficha; se ata al syncId real creado en el intake.
  const storedDocumentId = documentId ? String(documentId) : linkedSyncId
  const storedPatientId = isPlaceholderPatientKey(patientId) ? linkedSyncId : patientId ? String(patientId) : linkedSyncId
  const row = await withPgClient(async (client) => {
    const { rows } = await client.query(SQL_INSERT, [
      id,
      canonicalClinicId,
      type,
      storedDocumentId,
      storedPatientId,
      title ? String(title).slice(0, 500) : null,
      contentText ? String(contentText).slice(0, 200_000) : null,
      storedSignature,
      JSON.stringify(storedForm),
    ])
    return rows[0]
  })

  return {
    id: row.id,
    clinicId: row.clinic_id,
    documentType: row.document_type,
    documentId: row.document_id,
    patientId: row.patient_id,
    createdAt: row.created_at,
    intake: intakeResult,
    formData: storedForm,
    signatureBase64: storedSignature,
  }
}
