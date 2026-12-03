import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withPgClient } from './durableStore.js'
import { splitSqlStatements } from './consultasRepository.js'
import { pushClinicSnapshot } from './clinicalSyncStore.js'
import { isCanonicalUuid, normalizeBirthDate } from '../../shared/patientIdentity.js'
import {
  buildKioskIntakeSignature,
  tabletAnswersToAnamnesis,
} from '../../shared/kioskIntakeBridge.js'

const MIGRATION_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../db/migrations/20261030120000_kiosk_patients.sql',
)

const SQL_INSERT_PATIENT = `
  INSERT INTO patients (
    id, clinic_id, sync_id, document_type, document_number,
    first_name, last_name, phone, anamnesis, signature_base64, source
  ) VALUES (
    $1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, 'kiosk'
  )
  RETURNING id, sync_id, clinic_id, created_at
`

let schemaReady = null

export async function ensureKioskPatientsSchema() {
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

function buildPatientPayload({
  clinicId,
  syncId,
  kioskOriginId,
  datosBasicos,
  anamnesis,
  signatureBase64,
  now,
}) {
  const birthDate = normalizeBirthDate(datosBasicos.birthDate)
  const kioskIntakeSignature = buildKioskIntakeSignature({
    signature: signatureBase64,
    datos: datosBasicos,
    signedAt: now,
  })
  return {
    syncId,
    kioskOriginId,
    clinicalRecordId: syncId,
    clinicId,
    documentType: datosBasicos.documentType,
    documentNumber: datosBasicos.documentNumber,
    firstName: datosBasicos.firstName,
    lastName: datosBasicos.lastName,
    phone: datosBasicos.phone || '',
    birthDate,
    gender: 'O',
    phase: 'VALORACION_RAPIDA',
    valuationOnly: true,
    createdAt: now,
    updatedAt: now,
    source: 'kiosk',
    kioskIntake: true,
    anamnesis: anamnesis || {},
    ...(kioskIntakeSignature ? { kioskIntakeSignature } : {}),
  }
}

/**
 * Si la cédula ya tiene ficha UUID, el kiosco no publica una segunda persona.
 * La fila SQL `patients` conserva el id de tableta como rastro histórico.
 */
async function findCanonicalPatientSyncId(clinicId, documentNumber) {
  const clinic = String(clinicId || '').trim()
  const document = String(documentNumber || '').trim()
  if (!clinic || !document) return ''
  try {
    return await withPgClient(async (client) => {
      const chart = await client.query(
        `SELECT patient_sync_id
           FROM patient_clinical_charts
          WHERE clinica_id = $1::text
            AND document_number = $2::text
            AND patient_sync_id !~ '^kiosk-'
          ORDER BY clinical_revision DESC NULLS LAST
          LIMIT 1`,
        [clinic, document],
      )
      const chartId = String(chart.rows[0]?.patient_sync_id || '').trim()
      if (isCanonicalUuid(chartId)) return chartId

      const emr = await client.query(
        `SELECT legacy_sync_id
           FROM emr_v2_patients
          WHERE clinica_id = $1::text
            AND numero_documento = $2::text
            AND legacy_sync_id !~ '^kiosk-'
            AND numero_documento !~ '^SYNC-'
          ORDER BY updated_at DESC
          LIMIT 1`,
        [clinic, document],
      )
      const legacy = String(emr.rows[0]?.legacy_sync_id || '').trim()
      return isCanonicalUuid(legacy) ? legacy : ''
    })
  } catch (error) {
    console.error(
      '[Kiosco] No se pudo resolver la ficha canónica:',
      error instanceof Error ? error.message : error,
    )
    return ''
  }
}

/**
 * Persiste el intake de kiosco en PostgreSQL y lo publica en el snapshot
 * clínico para que Dexie lo descargue en el próximo pull (sin alterar
 * la lógica interna de merge de sincronización).
 */
export async function saveKioskIntake({ clinicId, datosBasicos, anamnesis, signatureBase64 }) {
  const canonicalClinicId = String(clinicId || '').trim()
  if (!canonicalClinicId) {
    const error = new Error('clinicId es requerido.')
    error.status = 400
    throw error
  }

  await ensureKioskPatientsSchema()

  const id = randomUUID()
  const kioskOriginId = `kiosk-${id}`
  const birthDate = normalizeBirthDate(datosBasicos?.birthDate)
  const canonicalSyncId = await findCanonicalPatientSyncId(
    canonicalClinicId,
    datosBasicos?.documentNumber,
  )
  const publishedSyncId = canonicalSyncId || kioskOriginId
  const now = new Date().toISOString()
  const anamnesisBase = anamnesis && typeof anamnesis === 'object' ? anamnesis : {}
  const guardianName = String(datosBasicos?.guardianName || '').trim()
  const guardianDocument = String(datosBasicos?.guardianDocument || '').trim()
  const anamnesisJson = {
    ...anamnesisBase,
    ...(datosBasicos?.esMenorDeEdad
      ? {
          esMenorDeEdad: true,
          guardianName,
          guardianDocument,
        }
      : {}),
  }

  const row = await withPgClient(async (client) => {
    const { rows } = await client.query(SQL_INSERT_PATIENT, [
      id,
      canonicalClinicId,
      kioskOriginId,
      datosBasicos.documentType,
      datosBasicos.documentNumber,
      datosBasicos.firstName,
      datosBasicos.lastName,
      datosBasicos.phone || null,
      JSON.stringify(anamnesisJson),
      signatureBase64,
    ])
    return rows[0]
  })

  const patientPayload = buildPatientPayload({
    clinicId: canonicalClinicId,
    syncId: publishedSyncId,
    kioskOriginId,
    datosBasicos: { ...datosBasicos, birthDate },
    anamnesis: anamnesisJson,
    signatureBase64,
    now,
  })

  // Firma solo en PostgreSQL (TEXT). El pull recibe demografía + anamnesis clínica.
  // Sembrar valuationDraft en el mismo push para que la ficha no abra en blanco.
  const clinicalAnamnesis = tabletAnswersToAnamnesis(
    {
      chiefComplaint: '',
      currentIllness: '',
      allergies: { medications: '', anesthesia: '', other: '' },
      systemicDiseases: [],
      systemicDiseasesOther: '',
      criticalMedications: [],
      currentMedications: '',
      dentalHistory: '',
      familyHistory: '',
    },
    anamnesisJson,
  )
  const valuationDraft = {
    anamnesis: clinicalAnamnesis,
    diagnoses: [],
    treatmentPlan: [],
    budgetItems: [],
    budget: { subtotal: 0, discount: 0, total: 0, currency: 'COP' },
    evolutionNotes: [],
    informedConsents: [],
  }
  const draftPayload = {
    patientId: publishedSyncId,
    patientSyncId: publishedSyncId,
    clinicalRecordId: publishedSyncId,
    documentNumber: String(datosBasicos.documentNumber || '').trim(),
    kioskOriginId,
    clinicalRevision: 1,
    syncStatus: 'synced',
    syncError: null,
    contentHash: 'kiosk-intake',
    valuationDraft,
    clinicalDraft: null,
    odontogramDraft: null,
    evolutionNotes: [],
    clinicalUpdatedAt: now,
    updatedAt: now,
  }

  // No bloquear el ack de la tableta si el snapshot tarda (cola de sync).
  void pushClinicSnapshot(canonicalClinicId, {
    patients: [
      {
        syncId: publishedSyncId,
        clinicId: canonicalClinicId,
        updatedAt: now,
        payload: patientPayload,
      },
    ],
    drafts: [
      {
        syncId: `draft:${publishedSyncId}`,
        clinicId: canonicalClinicId,
        updatedAt: now,
        payload: draftPayload,
      },
    ],
  }).catch((error) => {
    console.error(
      '[Kiosco] pushClinicSnapshot diferido falló:',
      error instanceof Error ? error.message : error,
    )
  })

  return {
    id: row.id,
    syncId: publishedSyncId,
    kioskOriginId,
    clinicId: row.clinic_id,
    createdAt: row.created_at,
    birthDate,
  }
}
