import Dexie, { type EntityTable } from 'dexie'
import {
  applyEncryptionMiddleware,
  clearEncryptedTables,
  cryptoOptions,
} from 'dexie-encrypted'
import type { Patient } from '@/types/patient'
import {
  getLocalEncryptionKeyPromise,
  hydrateLocalEncryptionFromAuth,
  lockLocalEncryption,
} from '@/db/localEncryptionKey'
import { getStoredApiAuth } from '@/services/apiAuthService'
import type { OdontogramData } from '@/types/odontogram'
import type { ClinicalRecord } from '@/types/clinicalRecord'
import type { DigitalSignature } from '@/types/signature'
import type { Appointment, ScheduleColumn } from '@/types/appointment'
import type { ScheduleBlock } from '@/types/scheduleBlock'
import type { PriceItem, UserProfile } from '@/types/user'
import type { AuthSession, UserCredentials } from '@/types/auth'
import type { AuditLogEntry } from '@/types/audit'
import type { ClinicalRecordAddendum } from '@/types/addendum'
import type { EvolutionNoteAddendum } from '@/types/evolutionNoteAddendum'
import type { SyncOutboxEntry } from '@/types/syncOutbox'
import type { SyncQueueAttachment } from '@/types/syncQueue'
import type { EmrV2OutboxEntry } from '@/types/emrV2Outbox'
import type {
  OfflineClinica,
  OfflineHistoriaClinica,
  OfflinePaciente,
  OfflineSyncQueueItem,
  OfflineUsuario,
} from '@/types/offlineMirror'
import type {
  ClinicalAuditLogEntry,
  PatientClinicalDraft,
} from '@/types/patientClinicalDraft'
import type { CatalogItem, CatalogMeta } from '@/types/catalog'
import type {
  DeletedDiagnosticAidTombstone,
  DiagnosticAid,
  DiagnosticAidBlobRecord,
} from '@/types/diagnosticAid'
import type {
  DentalService,
  DentalServiceAuthorizedSpecialty,
  DentalServicePrice,
  Professional,
} from '@/types/dentalServiceCatalog'
import { DEMO_DEFAULT_PASSWORD } from '@/types/auth'
import { seedUserCredentials } from '@/services/authService'
import { seedCatalogsIfEmpty } from '@/services/catalogService'
import { assignPatientSyncId, generateId } from '@/utils'
import {
  getCurrentClinicId,
  isApplyingRemotePull,
  isClinicalSyncSuppressed,
  notifyClinicalRecordDirty,
  withClinicalSyncSuppressed,
} from '@/services/clinicalSyncState'
import { resolveClinicSyncId } from '../../shared/clinicalSyncScope.js'
import {
  orphanUuidDentalEmrDbName,
  resolveDentalEmrDbNameFromUser,
  sanitizeDentalDbSegment,
} from '../../shared/dentalEmrDbName.js'
import { dentalServiceSpecialtyId, normalizeOrganizationId } from '@/utils/organizationId'
import {
  preserveEvolutionWorkflowStatus,
  shouldReplaceClinicalDocument,
} from '../../shared/clinicalRecordGuard.js'
import type { RehusSpecialtyId } from '@/constants/rehusSpecialties'
import type { ElectronicInvoice } from '@/types/invoice'
import type { ElectronicCreditNote } from '@/types/creditNote'
import type { ClinicBillingSettingsRecord } from '@/types/billingModality'
import type { RdaCryptographicConsent, RdaExternalHistory } from '@/types/rdaExternalHistory'
import type { TemporaryRipsRecord } from '@/types/ripsTemporal'
import type { RipsQueueEntry } from '@/types/ripsQueue'
import type { RipsSubmission } from '@/types/ripsSubmission'
import type { ConsecutivoPrestador, ReciboCaja } from '@/types/atencionPago'
import {
  backfillDraftEvolutionNotes,
  backfillEvolutionNotesRipsMetadata,
} from '@/types/evolutionNoteRips'
import { stripEvolutionNotesPatientSignatures } from '@/types/evolutionNote'
import { CREDIT_NOTE_IMMUTABILITY_MESSAGE } from '@/types/creditNote'
import { isAutoTestSeedDisabled } from '@/db/autoSeedPreference'
import {
  assertElectronicInvoiceMutableUpdate,
} from '@/services/invoiceImmutabilityService'

export { sanitizeDentalDbSegment }

/** Nombre IndexedDB canónico: DentalEMR_canonical_${clinicaCanonica} */
export function resolveDentalEmrDbName(
  userId?: string | null,
  clinicaId?: string | null,
): string {
  let authUser: { id?: string; clinicId?: string; email?: string } | null = null
  try {
    authUser = getStoredApiAuth()?.user ?? null
  } catch {
    authUser = null
  }
  return resolveDentalEmrDbNameFromUser(authUser, { userId, clinicaId })
}

export class DentalDatabase extends Dexie {
  patients!: EntityTable<Patient, 'id'>
  odontograms!: EntityTable<OdontogramData, 'id'>
  clinicalRecords!: EntityTable<ClinicalRecord, 'id'>
  signatures!: EntityTable<DigitalSignature, 'id'>
  appointments!: EntityTable<Appointment, 'id'>
  scheduleColumns!: EntityTable<ScheduleColumn, 'id'>
  scheduleBlocks!: EntityTable<ScheduleBlock, 'id'>
  users!: EntityTable<UserProfile, 'id'>
  prices!: EntityTable<PriceItem, 'id'>
  userCredentials!: EntityTable<UserCredentials, 'userId'>
  sessions!: EntityTable<AuthSession, 'id'>
  auditLogs!: EntityTable<AuditLogEntry, 'id'>
  clinicalAddendums!: EntityTable<ClinicalRecordAddendum, 'id'>
  patientClinicalDrafts!: EntityTable<PatientClinicalDraft, 'patientId'>
  /** Bitácora médico-legal append-only (Res. 1995): nunca update/delete de filas. */
  clinicalAuditLogs!: EntityTable<ClinicalAuditLogEntry, 'id'>
  catalogMeta!: EntityTable<CatalogMeta, 'id'>
  catalogItems!: EntityTable<CatalogItem, 'id'>
  diagnosticAids!: EntityTable<DiagnosticAid, 'id'>
  diagnosticAidBlobs!: EntityTable<DiagnosticAidBlobRecord, 'id'>
  /** IDs de exámenes quitados: el pull no debe reinsertarlos. */
  deletedDiagnosticAids!: EntityTable<DeletedDiagnosticAidTombstone, 'id'>
  dentalServices!: EntityTable<DentalService, 'id'>
  dentalServiceSpecialties!: EntityTable<DentalServiceAuthorizedSpecialty, 'id'>
  professionals!: EntityTable<Professional, 'id'>
  dentalServicePrices!: EntityTable<DentalServicePrice, 'id'>
  electronicInvoices!: EntityTable<ElectronicInvoice, 'id'>
  electronicCreditNotes!: EntityTable<ElectronicCreditNote, 'id'>
  evolutionNoteAddendums!: EntityTable<EvolutionNoteAddendum, 'id'>
  syncOutbox!: EntityTable<SyncOutboxEntry, 'id'>
  syncQueue!: EntityTable<SyncQueueAttachment, 'id'>
  clinicBillingSettings!: EntityTable<ClinicBillingSettingsRecord, 'id'>
  rdaConsents!: EntityTable<RdaCryptographicConsent, 'id'>
  rdaExternalHistories!: EntityTable<RdaExternalHistory, 'id'>
  ripsTemporales!: EntityTable<TemporaryRipsRecord, 'id'>
  /** Outbox RIPS (Res. 2275): un sobre por evolución, con CUV o error MUV. */
  rips_queue!: EntityTable<RipsQueueEntry, 'id'>
  /** Historial de radicaciones RIPS ante el MUV. `payload_json` no está indexado. */
  rips_submissions!: EntityTable<RipsSubmission, 'id'>
  consecutivosPrestador!: EntityTable<ConsecutivoPrestador, 'id'>
  recibosCaja!: EntityTable<ReciboCaja, 'id'>
  /** Espejo Postgres multi-tenant (offline-first → AWS RDS). */
  pacientes!: EntityTable<OfflinePaciente, 'id'>
  historias_clinicas!: EntityTable<OfflineHistoriaClinica, 'id'>
  usuarios!: EntityTable<OfflineUsuario, 'id'>
  clinicas!: EntityTable<OfflineClinica, 'id'>
  /** Cola genérica de mutaciones offline hacia Postgres. Distinta de syncQueue (adjuntos). */
  sync_queue!: EntityTable<OfflineSyncQueueItem, 'id'>
  /** Outbox FIFO de mutaciones granulares /api/v2/ (EMR Server-First). */
  emrV2Outbox!: EntityTable<EmrV2OutboxEntry, 'id'>

  constructor(dbName = resolveDentalEmrDbName()) {
    super(dbName)

    // Cifrado en reposo (Ley 1581): payloads clínicos. Los índices siguen en claro
    // para no romper búsquedas (documentNumber, patientId, signedAt, …).
    // Debe aplicarse ANTES de declarar version().
    applyEncryptionMiddleware(
      this,
      getLocalEncryptionKeyPromise(dbName),
      {
        patients: cryptoOptions.NON_INDEXED_FIELDS,
        clinicalRecords: cryptoOptions.NON_INDEXED_FIELDS,
        odontograms: cryptoOptions.NON_INDEXED_FIELDS,
        patientClinicalDrafts: cryptoOptions.NON_INDEXED_FIELDS,
      },
      async (database) => {
        // Cambio de llave (otro usuario/clínica): vacía solo tablas cifradas.
        await clearEncryptedTables(database)
      },
    )

    this.version(1).stores({
      patients: '++id, documentNumber, lastName, createdAt',
      odontograms: '++id, patientId, updatedAt',
      clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
      signatures: '++id, recordId, signedAt',
      appointments: '++id, patientId, professionalId, unitId, startTime, status',
      users: '++id, email',
      prices: '++id, userId, cupsCode',
    })

    this.version(2).stores({
      patients: '++id, documentNumber, lastName, createdAt',
      odontograms: '++id, patientId, updatedAt',
      clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
      signatures: '++id, recordId, signedAt',
      appointments: '++id, patientId, professionalId, unitId, startTime, status',
      users: '++id, email',
      prices: '++id, userId, cupsCode',
    })

    this.version(3).stores({
      patients: '++id, documentNumber, lastName, createdAt',
      odontograms: '++id, patientId, updatedAt',
      clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
      signatures: '++id, recordId, signedAt',
      appointments: '++id, columnId, startTime, status, procedureType',
      scheduleColumns: 'id, order, name',
      users: '++id, email',
      prices: '++id, userId, cupsCode',
    })

    this.version(4).stores({
      patients: '++id, documentNumber, lastName, createdAt',
      odontograms: '++id, patientId, updatedAt',
      clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
      signatures: '++id, recordId, signedAt',
      appointments: '++id, columnId, startTime, status, procedureType',
      scheduleColumns: 'id, order, name',
      users: '++id, email',
      prices: '++id, userId, cupsCode',
      userCredentials: 'userId',
      sessions: 'id, userId, expiresAt, createdAt',
      auditLogs: 'id, userId, action, timestamp, resourceType',
    })

    this.version(5).stores({
      patients: '++id, documentNumber, lastName, createdAt',
      odontograms: '++id, patientId, updatedAt',
      clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
      signatures: '++id, recordId, signedAt, authorUserId',
      appointments: '++id, columnId, startTime, status, procedureType',
      scheduleColumns: 'id, order, name',
      users: '++id, email',
      prices: '++id, userId, cupsCode',
      userCredentials: 'userId',
      sessions: 'id, userId, expiresAt, createdAt',
      auditLogs: 'id, userId, action, timestamp, resourceType',
      clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
    })

    this.version(6).stores({
      patients: '++id, documentNumber, lastName, createdAt',
      odontograms: '++id, patientId, updatedAt',
      clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
      signatures: '++id, recordId, signedAt, authorUserId',
      appointments: '++id, columnId, startTime, status, procedureType',
      scheduleColumns: 'id, order, name',
      users: '++id, email',
      prices: '++id, userId, cupsCode',
      userCredentials: 'userId',
      sessions: 'id, userId, expiresAt, createdAt',
      auditLogs: 'id, userId, action, timestamp, resourceType',
      clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
      catalogMeta: 'id',
      catalogItems: 'id, catalogType, code',
    })

    this.version(7).stores({
      patients: '++id, documentNumber, lastName, createdAt',
      odontograms: '++id, patientId, updatedAt',
      clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
      signatures: '++id, recordId, signedAt, authorUserId',
      appointments: '++id, columnId, startTime, status, procedureType',
      scheduleColumns: 'id, order, name',
      scheduleBlocks: '++id, date, type, columnId',
      users: '++id, email',
      prices: '++id, userId, cupsCode',
      userCredentials: 'userId',
      sessions: 'id, userId, expiresAt, createdAt',
      auditLogs: 'id, userId, action, timestamp, resourceType',
      clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
      catalogMeta: 'id',
      catalogItems: 'id, catalogType, code',
    })

    this.version(8).stores({
      patients: '++id, documentNumber, lastName, createdAt',
      odontograms: '++id, patientId, updatedAt',
      clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
      signatures: '++id, recordId, signedAt, authorUserId',
      appointments: '++id, columnId, startTime, status, procedureType',
      scheduleColumns: 'id, order, name',
      scheduleBlocks: '++id, date, type, columnId',
      patientClinicalDrafts: 'patientId, updatedAt',
      users: '++id, email',
      prices: '++id, userId, cupsCode',
      userCredentials: 'userId',
      sessions: 'id, userId, expiresAt, createdAt',
      auditLogs: 'id, userId, action, timestamp, resourceType',
      clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
      catalogMeta: 'id',
      catalogItems: 'id, catalogType, code',
    })

    this.version(9).stores({
      patients: '++id, documentNumber, lastName, createdAt',
      odontograms: '++id, patientId, updatedAt',
      clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
      signatures: '++id, recordId, signedAt, authorUserId',
      appointments: '++id, columnId, startTime, status, procedureType',
      scheduleColumns: 'id, order, name',
      scheduleBlocks: '++id, date, type, columnId',
      patientClinicalDrafts: 'patientId, updatedAt',
      users: '++id, email',
      prices: '++id, userId, cupsCode',
      userCredentials: 'userId',
      sessions: 'id, userId, expiresAt, createdAt',
      auditLogs: 'id, userId, action, timestamp, resourceType',
      clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
      catalogMeta: 'id',
      catalogItems: 'id, catalogType, code',
      diagnosticAids: 'id, patientId, encounterId, [patientId+encounterId], fileType, createdAt',
    })

    this.version(10)
      .stores({
        patients: '++id, documentNumber, lastName, createdAt, phase',
        odontograms: '++id, patientId, updatedAt',
        clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
        signatures: '++id, recordId, signedAt, authorUserId',
        appointments: '++id, columnId, startTime, status, procedureType',
        scheduleColumns: 'id, order, name',
        scheduleBlocks: '++id, date, type, columnId',
        patientClinicalDrafts: 'patientId, updatedAt',
        users: '++id, email',
        prices: '++id, userId, cupsCode',
        userCredentials: 'userId',
        sessions: 'id, userId, expiresAt, createdAt',
        auditLogs: 'id, userId, action, timestamp, resourceType',
        clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
        catalogMeta: 'id',
        catalogItems: 'id, catalogType, code',
        diagnosticAids: 'id, patientId, encounterId, [patientId+encounterId], fileType, createdAt',
      })
      .upgrade(async (tx) => {
        const patients = await tx.table('patients').toArray()
        const now = new Date().toISOString()
        for (const patient of patients) {
          if (!patient.phase) {
            await tx.table('patients').update(patient.id, {
              phase: 'VALORACION_RAPIDA',
              updatedAt: now,
            })
          }
        }
      })

    this.version(11).stores({
      patients: '++id, documentNumber, lastName, createdAt, phase',
      odontograms: '++id, patientId, updatedAt',
      clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
      signatures: '++id, recordId, signedAt, authorUserId',
      appointments: '++id, columnId, startTime, status, procedureType',
      scheduleColumns: 'id, order, name',
      scheduleBlocks: '++id, date, type, columnId',
      patientClinicalDrafts: 'patientId, updatedAt',
      users: '++id, email',
      prices: '++id, userId, cupsCode',
      userCredentials: 'userId',
      sessions: 'id, userId, expiresAt, createdAt',
      auditLogs: 'id, userId, action, timestamp, resourceType',
      clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
      catalogMeta: 'id',
      catalogItems: 'id, catalogType, code',
      diagnosticAids: 'id, patientId, encounterId, [patientId+encounterId], fileType, createdAt',
    })

    this.version(12)
      .stores({
        patients: '++id, documentNumber, lastName, createdAt, phase',
        odontograms: '++id, patientId, updatedAt',
        clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
        signatures: '++id, recordId, signedAt, authorUserId',
        appointments: '++id, columnId, startTime, status, procedureType',
        scheduleColumns: 'id, order, name',
        scheduleBlocks: '++id, date, type, columnId',
        patientClinicalDrafts: 'patientId, updatedAt',
        users: '++id, email',
        prices: '++id, userId, cupsCode',
        userCredentials: 'userId',
        sessions: 'id, userId, expiresAt, createdAt',
        auditLogs: 'id, userId, action, timestamp, resourceType',
        clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
        catalogMeta: 'id',
        catalogItems: 'id, catalogType, code',
        diagnosticAids: 'id, patientId, encounterId, [patientId+encounterId], fileType, createdAt',
        dentalServices:
          'id, organizationId, internalCode, [organizationId+internalCode], cupsCode, isActive',
        dentalServiceSpecialties:
          'id, serviceId, rehusSpecialtyId, [serviceId+rehusSpecialtyId]',
        professionals: 'id, userId, organizationId, rehusSpecialty, isActive',
        dentalServicePrices: 'id, serviceId, userId, [serviceId+userId]',
      })
      .upgrade(async (tx) => {
        const users = await tx.table('users').toArray()
        const now = new Date().toISOString()

        for (const user of users) {
          if (!user?.id) continue
          if (user.role !== 'odontologo' && user.role !== 'admin' && user.role !== 'superadmin') {
            continue
          }

          const existing = await tx.table('professionals').where('userId').equals(user.id).first()
          if (existing) continue

          const organizationId = normalizeOrganizationId(user.providerNit, user.id)
          const rehusSpecialty = (user.thsSpecialty ?? 'odontologia_general') as RehusSpecialtyId

          await tx.table('professionals').add({
            id: generateId(),
            userId: user.id,
            organizationId,
            documentType: user.documentType ?? 'CC',
            documentNumber: user.documentNumber ?? '',
            firstName: user.firstName ?? '',
            lastName: user.lastName ?? '',
            rehusSpecialty,
            repsCode: user.repsCode,
            isActive: true,
            createdAt: now,
            updatedAt: now,
          })
        }

        const prices = await tx.table('prices').toArray()
        for (const price of prices) {
          if (!price?.userId || !price.cupsCode) continue
          const user = users.find((item) => item.id === price.userId)
          if (!user) continue

          const organizationId = normalizeOrganizationId(user.providerNit, user.id)
          const internalCode = String(price.cupsCode).trim().toUpperCase()
          const serviceId = `svc:${organizationId}:${internalCode}`

          const existingService = await tx.table('dentalServices').get(serviceId)
          if (!existingService) {
            const isCustom = internalCode.startsWith('CUSTOM_')
            await tx.table('dentalServices').add({
              id: serviceId,
              organizationId,
              internalCode,
              name: price.procedure ?? internalCode,
              description: '',
              category: isCustom ? 'otro' : 'operatoria',
              cupsCode: isCustom ? null : internalCode.replace(/\D/g, '').padStart(6, '0').slice(0, 6),
              requiereCupsRips: !isCustom,
              cupsHomologo: null,
              defaultPrice: price.price ?? 0,
              currency: 'COP',
              isActive: true,
              createdAt: now,
              updatedAt: now,
            })

            await tx.table('dentalServiceSpecialties').add({
              id: dentalServiceSpecialtyId(serviceId, 'odontologia_general'),
              serviceId,
              rehusSpecialtyId: 'odontologia_general',
              createdAt: now,
            })
          }

          const priceId = `dsp:${serviceId}:${price.userId}`
          const existingPrice = await tx.table('dentalServicePrices').get(priceId)
          if (!existingPrice) {
            await tx.table('dentalServicePrices').add({
              id: priceId,
              serviceId,
              userId: price.userId,
              price: price.price ?? 0,
              currency: 'COP',
              updatedAt: now,
            })
          }
        }
      })

    this.version(13)
      .stores({
        patients: '++id, documentNumber, lastName, createdAt, phase',
        odontograms: '++id, patientId, updatedAt',
        clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
        signatures: '++id, recordId, signedAt, authorUserId',
        appointments: '++id, columnId, startTime, status, procedureType',
        scheduleColumns: 'id, order, name',
        scheduleBlocks: '++id, date, type, columnId',
        patientClinicalDrafts: 'patientId, updatedAt',
        users: '++id, email',
        prices: '++id, userId, cupsCode',
        userCredentials: 'userId',
        sessions: 'id, userId, expiresAt, createdAt',
        auditLogs: 'id, userId, action, timestamp, resourceType',
        clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
        catalogMeta: 'id',
        catalogItems: 'id, catalogType, code',
        diagnosticAids: 'id, patientId, encounterId, [patientId+encounterId], fileType, createdAt',
        dentalServices:
          'id, organizationId, internalCode, [organizationId+internalCode], cupsCode, isActive',
        dentalServiceSpecialties:
          'id, serviceId, rehusSpecialtyId, [serviceId+rehusSpecialtyId]',
        professionals: 'id, userId, organizationId, rehusSpecialty, isActive',
        dentalServicePrices: 'id, serviceId, userId, [serviceId+userId]',
      })
      .upgrade(async (tx) => {
        const now = new Date().toISOString()
        const services = await tx.table('dentalServices').toArray()
        const generalCategories = new Set([
          'consulta',
          'operatoria',
          'preventivo',
          'exodoncia',
          'otro',
        ])

        for (const service of services) {
          if (!generalCategories.has(String(service.category ?? ''))) continue

          const linkId = dentalServiceSpecialtyId(service.id, 'odontologia_general')
          const existing = await tx.table('dentalServiceSpecialties').get(linkId)
          if (existing) continue

          await tx.table('dentalServiceSpecialties').add({
            id: linkId,
            serviceId: service.id,
            rehusSpecialtyId: 'odontologia_general',
            createdAt: now,
          })
        }
      })

    this.version(14)
      .stores({
        patients: '++id, documentNumber, lastName, createdAt, phase',
        odontograms: '++id, patientId, updatedAt',
        clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
        signatures: '++id, recordId, signedAt, authorUserId',
        appointments: '++id, columnId, startTime, status, procedureType',
        scheduleColumns: 'id, order, name',
        scheduleBlocks: '++id, date, type, columnId',
        patientClinicalDrafts: 'patientId, updatedAt',
        users: '++id, email',
        prices: '++id, userId, cupsCode',
        userCredentials: 'userId',
        sessions: 'id, userId, expiresAt, createdAt',
        auditLogs: 'id, userId, action, timestamp, resourceType',
        clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
        catalogMeta: 'id',
        catalogItems: 'id, catalogType, code',
        diagnosticAids: 'id, patientId, encounterId, [patientId+encounterId], fileType, createdAt',
        dentalServices:
          'id, organizationId, internalCode, [organizationId+internalCode], cupsCode, isActive',
        dentalServiceSpecialties:
          'id, serviceId, rehusSpecialtyId, [serviceId+rehusSpecialtyId]',
        professionals: 'id, userId, organizationId, rehusSpecialty, isActive',
        dentalServicePrices: 'id, serviceId, userId, [serviceId+userId]',
        electronicInvoices:
          'id, patientId, invoiceNumber, status, issueDate, professionalId, createdAt',
      })

    this.version(15)
      .stores({
        patients: '++id, documentNumber, lastName, createdAt, phase',
        odontograms: '++id, patientId, updatedAt',
        clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
        signatures: '++id, recordId, signedAt, authorUserId',
        appointments: '++id, columnId, startTime, status, procedureType',
        scheduleColumns: 'id, order, name',
        scheduleBlocks: '++id, date, type, columnId',
        patientClinicalDrafts: 'patientId, updatedAt',
        users: '++id, email',
        prices: '++id, userId, cupsCode',
        userCredentials: 'userId',
        sessions: 'id, userId, expiresAt, createdAt',
        auditLogs: 'id, userId, action, timestamp, resourceType',
        clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
        catalogMeta: 'id',
        catalogItems: 'id, catalogType, code',
        diagnosticAids: 'id, patientId, encounterId, [patientId+encounterId], fileType, createdAt',
        dentalServices:
          'id, organizationId, internalCode, [organizationId+internalCode], cupsCode, isActive',
        dentalServiceSpecialties:
          'id, serviceId, rehusSpecialtyId, [serviceId+rehusSpecialtyId]',
        professionals: 'id, userId, organizationId, rehusSpecialty, isActive',
        dentalServicePrices: 'id, serviceId, userId, [serviceId+userId]',
        electronicInvoices:
          'id, patientId, invoiceNumber, status, issueDate, professionalId, createdAt',
        evolutionNoteAddendums:
          'id, patientId, parentRecordId, parentEvolutionNoteId, signedAt, authorUserId',
        syncOutbox: 'id, entityType, action, patientId, evolutionNoteId, createdAt',
      })

    this.version(16)
      .stores({
        patients: '++id, documentNumber, lastName, createdAt, phase',
        odontograms: '++id, patientId, updatedAt',
        clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
        signatures: '++id, recordId, signedAt, authorUserId',
        appointments: '++id, columnId, startTime, status, procedureType',
        scheduleColumns: 'id, order, name',
        scheduleBlocks: '++id, date, type, columnId',
        patientClinicalDrafts: 'patientId, updatedAt',
        users: '++id, email',
        prices: '++id, userId, cupsCode',
        userCredentials: 'userId',
        sessions: 'id, userId, expiresAt, createdAt',
        auditLogs: 'id, userId, action, timestamp, resourceType',
        clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
        catalogMeta: 'id',
        catalogItems: 'id, catalogType, code',
        diagnosticAids: 'id, patientId, encounterId, [patientId+encounterId], fileType, createdAt',
        dentalServices:
          'id, organizationId, internalCode, [organizationId+internalCode], cupsCode, isActive',
        dentalServiceSpecialties:
          'id, serviceId, rehusSpecialtyId, [serviceId+rehusSpecialtyId]',
        professionals: 'id, userId, organizationId, rehusSpecialty, isActive',
        dentalServicePrices: 'id, serviceId, userId, [serviceId+userId]',
        electronicInvoices:
          'id, patientId, invoiceNumber, status, issueDate, professionalId, createdAt',
        electronicCreditNotes:
          'id, patientId, creditNoteNumber, originalInvoiceNumber, originalInvoiceId, status, createdAt',
        evolutionNoteAddendums:
          'id, patientId, parentRecordId, parentEvolutionNoteId, signedAt, authorUserId',
        syncOutbox: 'id, entityType, action, patientId, evolutionNoteId, createdAt',
      })

    this.version(17)
      .stores({
        patients: '++id, documentNumber, lastName, createdAt, phase',
        odontograms: '++id, patientId, updatedAt',
        clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked',
        signatures: '++id, recordId, signedAt, authorUserId',
        appointments: '++id, columnId, startTime, status, procedureType',
        scheduleColumns: 'id, order, name',
        scheduleBlocks: '++id, date, type, columnId',
        patientClinicalDrafts: 'patientId, updatedAt',
        users: '++id, email',
        prices: '++id, userId, cupsCode',
        userCredentials: 'userId',
        sessions: 'id, userId, expiresAt, createdAt',
        auditLogs: 'id, userId, action, timestamp, resourceType',
        clinicalAddendums: '++id, parentRecordId, patientId, signedAt, authorUserId',
        catalogMeta: 'id',
        catalogItems: 'id, catalogType, code',
        diagnosticAids: 'id, patientId, encounterId, [patientId+encounterId], fileType, createdAt',
        diagnosticAidBlobs: 'id, aidId, fileName, createdAt',
        dentalServices:
          'id, organizationId, internalCode, [organizationId+internalCode], cupsCode, isActive',
        dentalServiceSpecialties:
          'id, serviceId, rehusSpecialtyId, [serviceId+rehusSpecialtyId]',
        professionals: 'id, userId, organizationId, rehusSpecialty, isActive',
        dentalServicePrices: 'id, serviceId, userId, [serviceId+userId]',
        electronicInvoices:
          'id, patientId, invoiceNumber, status, issueDate, professionalId, createdAt',
        electronicCreditNotes:
          'id, patientId, creditNoteNumber, originalInvoiceNumber, originalInvoiceId, status, createdAt',
        evolutionNoteAddendums:
          'id, patientId, parentRecordId, parentEvolutionNoteId, signedAt, authorUserId',
        syncOutbox: 'id, entityType, action, patientId, evolutionNoteId, createdAt',
      })

    this.version(18).stores({
      clinicBillingSettings: 'id',
    })

    this.version(19).stores({
      patients: '++id, documentNumber, lastName, createdAt, phase, ownerUserId',
    })

    this.version(20).upgrade(async (tx) => {
      const users = await tx.table('users').toArray()
      for (const user of users) {
        if (!user?.id) continue
        const digits = String(user.repsCode ?? '').replace(/\D/g, '')
        const patch: Record<string, unknown> = {}
        if (digits === '500000000001') {
          patch.repsCode = '6800103898-01'
        }
        if (!user.repsStatus && (patch.repsCode || user.repsCode)) {
          patch.repsStatus = 'activo'
        }
        if (user.id === 'user-demo-001' && !user.rethusNumber) {
          patch.rethusNumber = '438265'
          patch.rethusStatus = 'activo'
          patch.repsEnabledSpecialties = user.repsEnabledSpecialties ?? ['odontologia_general']
        }
        if (Object.keys(patch).length > 0) {
          await tx.table('users').update(user.id, patch)
        }
      }
    })

    this.version(21).upgrade(async (tx) => {
      const stripLicense = async (tableName: 'users' | 'professionals') => {
        const rows = await tx.table(tableName).toArray()
        for (const row of rows) {
          if (!row?.id || !('professionalLicense' in row)) continue
          delete row.professionalLicense
          await tx.table(tableName).put(row)
        }
      }
      await stripLicense('users')
      await stripLicense('professionals')
    })

    this.version(22).upgrade(async (tx) => {
      const users = await tx.table('users').toArray()
      for (const user of users) {
        if (!user?.id) continue
        const patch: Record<string, unknown> = {}
        if (!user.providerType) {
          const hasReps = Boolean(String(user.repsCode ?? '').replace(/\D/g, ''))
          const hasNit = Boolean(String(user.providerNit ?? '').replace(/\D/g, ''))
          const hasRethus = Boolean(String(user.rethusNumber ?? '').replace(/\D/g, ''))
          patch.providerType =
            hasReps && hasNit && !hasRethus ? 'institucion' : 'profesional_independiente'
        }
        if (!user.legalName) {
          patch.legalName =
            String(user.clinicName ?? '').trim() ||
            `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim()
        }
        if (Object.keys(patch).length > 0) {
          await tx.table('users').update(user.id, patch)
        }
      }
    })

    this.version(23)
      .stores({
        users: '++id, email, documentNumber, clinicId',
      })
      .upgrade(async (tx) => {
        const users = await tx.table('users').toArray()
        for (const user of users) {
          if (!user?.id) continue
          if (!user.clinicId) {
            await tx.table('users').update(user.id, { clinicId: user.id, isClinicOwner: true })
          }
        }
      })

    this.version(24).stores({
      rdaConsents: 'id, patientId, createdAt',
      rdaExternalHistories: 'id, patientId, receivedAt',
    })

    this.version(25)
      .stores({
        patients:
          '++id, documentNumber, lastName, createdAt, phase, ownerUserId, syncId, clinicId, pendingSync',
        appointments:
          '++id, columnId, startTime, status, procedureType, syncId, clinicId, pendingSync',
      })
      .upgrade(async (tx) => {
        for (const tableName of ['patients', 'appointments'] as const) {
          const rows = await tx.table(tableName).toArray()
          for (const row of rows) {
            if (!row?.id || row.syncId) continue
            await tx.table(tableName).update(row.id, { syncId: generateId() })
          }
        }
      })

    this.version(26)
      .stores({
        ripsTemporales:
          'id, clinicId, patientId, clinicalRecordId, numFactura, perfilFiscal, status, createdAt',
      })
      .upgrade(async (tx) => {
        const users = await tx.table('users').toArray()
        for (const user of users) {
          if (!user?.id || user.perfilFiscal) continue
          await tx.table('users').update(user.id, { perfilFiscal: 'Obligado_FEV' })
        }
      })

    this.version(27).stores({
      clinicalRecords: '++id, patientId, professionalId, signedAt, isLocked, syncId, clinicId, pendingSync',
      odontograms: '++id, patientId, updatedAt, syncId, clinicId, pendingSync',
      diagnosticAids:
        'id, patientId, encounterId, [patientId+encounterId], fileType, fileHash, createdAt, clinicId',
      syncQueue: 'id, entityType, patientId, encounterId, fileHash, aidId, status, createdAt, clinicId',
    })

    this.version(28).upgrade(async (tx) => {
      const users = await tx.table('users').toArray()
      const owner =
        users.find((user) => user.id === 'user-demo-admin') ||
        users.find((user) => user.role === 'admin' && user.isClinicOwner) ||
        users.find((user) => user.role === 'admin')
      if (!owner?.id) return
      await tx.table('users').update(owner.id, {
        role: 'admin',
        clinicId: owner.id,
        isClinicOwner: true,
        accessEnabled: true,
      })
      for (const user of users) {
        if (!user?.id || user.id === owner.id) continue
        const sameClinic =
          user.id === 'user-demo-001' ||
          user.clinicId === owner.id ||
          (user.clinicName && user.clinicName === owner.clinicName)
        if (sameClinic) {
          await tx.table('users').update(user.id, {
            clinicId: owner.id,
            isClinicOwner: false,
            accessEnabled: user.accessEnabled !== false,
          })
        }
      }
    })

    this.version(29).stores({
      consecutivosPrestador:
        'id, &[usuarioTitularId+tipoDocumento], usuarioTitularId, tipoDocumento',
      recibosCaja:
        'id, &[usuarioTitularId+tipoDocumento+consecutivo], usuarioTitularId, tipoDocumento, consecutivo',
    })

    // v30 — metadata RIPS (Res. 2275) dentro de cada nota de evolución.
    // Solo completa ripsMetadata ausente. No reescribe procedure, clinicalNote,
    // la firma ni contentHash.
    this.version(30).upgrade(async (tx) => {
      const records = await tx.table('clinicalRecords').toArray()
      for (const record of records) {
        if (!record?.id) continue
        const evolutionNotes = backfillEvolutionNotesRipsMetadata(record.evolutionNotes)
        if (evolutionNotes === record.evolutionNotes) continue
        await tx.table('clinicalRecords').update(record.id, { evolutionNotes })
      }

      const drafts = await tx.table('patientClinicalDrafts').toArray()
      for (const draft of drafts) {
        if (!draft?.patientId) continue
        const evolutionNotes = backfillEvolutionNotesRipsMetadata(draft.evolutionNotes)
        const valuationDraft = backfillDraftEvolutionNotes(draft.valuationDraft)
        const clinicalDraft = backfillDraftEvolutionNotes(draft.clinicalDraft)
        if (
          evolutionNotes === draft.evolutionNotes &&
          valuationDraft === draft.valuationDraft &&
          clinicalDraft === draft.clinicalDraft
        ) {
          continue
        }
        await tx.table('patientClinicalDrafts').update(draft.patientId, {
          evolutionNotes,
          valuationDraft,
          clinicalDraft,
        })
      }
    })

    // v31 — cola local RIPS (outbox). No migra filas: la tabla nace vacía.
    this.version(31).stores({
      rips_queue: '++id, &evolutionId, patientId, type, status, [status+type], updatedAt',
    })

    // v32 — Res. 1995/1999: evoluciones sin firma del paciente (autoría exclusiva del odontólogo).
    this.version(32).upgrade(async (tx) => {
      const stripNotes = (notes: unknown) =>
        Array.isArray(notes)
          ? stripEvolutionNotesPatientSignatures(
              notes as Array<Record<string, unknown>>,
            )
          : notes

      const stripNestedDraft = (draft: unknown) => {
        if (!draft || typeof draft !== 'object') return draft
        const current = draft as { evolutionNotes?: unknown }
        if (!Array.isArray(current.evolutionNotes)) return draft
        const evolutionNotes = stripNotes(current.evolutionNotes)
        if (evolutionNotes === current.evolutionNotes) return draft
        return { ...current, evolutionNotes }
      }

      const records = await tx.table('clinicalRecords').toArray()
      for (const record of records) {
        if (!record?.id) continue
        const evolutionNotes = stripNotes(record.evolutionNotes)
        if (evolutionNotes === record.evolutionNotes) continue
        await tx.table('clinicalRecords').update(record.id, { evolutionNotes })
      }

      const drafts = await tx.table('patientClinicalDrafts').toArray()
      for (const draft of drafts) {
        if (!draft?.patientId) continue
        const evolutionNotes = stripNotes(draft.evolutionNotes)
        const valuationDraft = stripNestedDraft(draft.valuationDraft)
        const clinicalDraft = stripNestedDraft(draft.clinicalDraft)
        if (
          evolutionNotes === draft.evolutionNotes &&
          valuationDraft === draft.valuationDraft &&
          clinicalDraft === draft.clinicalDraft
        ) {
          continue
        }
        await tx.table('patientClinicalDrafts').update(draft.patientId, {
          evolutionNotes,
          valuationDraft,
          clinicalDraft,
        })
      }
    })

    // v33 — Espejo Postgres (pacientes / historias_clinicas / usuarios / clinicas)
    // + cola offline sync_queue para subir mutaciones a AWS RDS.
    this.version(33).stores({
      pacientes: 'id, clinica_id, numero_documento, updated_at, deleted_at',
      historias_clinicas: 'id, paciente_id, clinica_id, estado, updated_at, deleted_at',
      usuarios: 'id, email, clinica_id',
      clinicas: 'id, codigo_reps, nombre',
      sync_queue: '++id, tabla_afectada, operacion, registro_id, timestamp, status',
    })

    // v34 — historial de radicaciones RIPS (Res. 2275). Tabla nueva y vacía.
    // Solo se declara el store nuevo: Dexie conserva pacientes, historias_clinicas
    // y el resto del esquema. `payload_json` no va en el índice.
    this.version(34).stores({
      rips_submissions: 'id, fecha_radicacion',
    })

    // v35 — clinicId defensivo en cola RIPS / facturas / citas.
    this.version(35).stores({
      rips_queue: '++id, &evolutionId, patientId, type, status, [status+type], updatedAt, clinicId',
      electronicInvoices:
        'id, patientId, invoiceNumber, status, issueDate, professionalId, createdAt, clinicId',
      appointments:
        '++id, patientId, professionalId, unitId, columnId, startTime, status, procedureType, syncId, clinicId, pendingSync',
    })

    // v36 — dexie-encrypted: tabla interna `_encryptionSettings` + re-cifrado
    // de patients / clinicalRecords / odontograms / patientClinicalDrafts.
    this.version(36).stores({})

    // v37 — tumbas de exámenes complementarios (Quitar → no reaparecen tras F5/sync).
    this.version(37).stores({
      deletedDiagnosticAids: 'id, clinicId, deletedAt',
    })

    // v38 — bitácora clínica inmutable + índices de sync del borrador vivo.
    this.version(38).stores({
      clinicalAuditLogs: 'id, patientSyncId, clinicaId, createdAt, clinicalRevision',
      patientClinicalDrafts: 'patientId, updatedAt, patientSyncId, syncStatus, clinicalRevision',
    })

    // v39 — outbox granular EMR v2 (/api/v2/).
    this.version(39).stores({
      emrV2Outbox:
        '++id, idempotencyKey, patientSyncId, kind, status, createdAt, updatedAt, [status+createdAt]',
    })

    // v40 — agenda durable: índices de sync en sillas y bloqueos.
    this.version(40).stores({
      scheduleColumns: 'id, order, name, syncId, clinicId, pendingSync',
      scheduleBlocks: '++id, date, type, columnId, syncId, clinicId, pendingSync',
    })
  }
}

// Desbloquea el vault si ya hay JWT de sesión (recarga de pestaña).
void hydrateLocalEncryptionFromAuth(getStoredApiAuth())

/** Instancia activa. Se recrea al cambiar user/clínica. */
export let db: DentalDatabase = new DentalDatabase()

/** Disparado cuando `db` se reapunta a otro IndexedDB (login / cambio de clínica). */
export const DENTAL_EMR_DB_CHANGED_EVENT = 'doctorseo-dental-db-changed'

function notifyDentalEmrDbChanged(reason: string): void {
  if (typeof window === 'undefined') return
  try {
    window.dispatchEvent(
      new CustomEvent(DENTAL_EMR_DB_CHANGED_EVENT, {
        detail: { name: db.name, reason },
      }),
    )
  } catch {
    /* ignore */
  }
}

export { lockLocalEncryption, hydrateLocalEncryptionFromAuth }

const hookedDatabases = new WeakSet<DentalDatabase>()

export async function ensureDentalDatabaseForAuth(
  userId?: string | null,
  clinicaId?: string | null,
): Promise<DentalDatabase> {
  const auth = getStoredApiAuth()
  const resolvedUserId = String(userId || auth?.user?.id || '').trim()
  const userForScope = {
    ...(auth?.user || {}),
    ...(resolvedUserId ? { id: resolvedUserId } : {}),
    ...(clinicaId ? { clinicId: String(clinicaId) } : {}),
  }
  const resolvedClinicId =
    resolveClinicSyncId(userForScope) ||
    String(clinicaId || '').trim() ||
    resolveClinicSyncId(auth?.user) ||
    getCurrentClinicId()

  if (auth?.token && resolvedUserId) {
    await hydrateLocalEncryptionFromAuth({
      token: auth.token,
      user: {
        ...userForScope,
        id: resolvedUserId,
        clinicId: resolvedClinicId,
        email: auth.user?.email || (userForScope as { email?: string }).email,
      },
    })
  }
  const nextName = resolveDentalEmrDbName(resolvedUserId || userId, resolvedClinicId || clinicaId)
  if (db.name === nextName) {
    registerDentalDatabaseHooks(db)
    // Misma BD, pero la llave de cifrado / sesión puede haber cambiado: forzar
    // re-lectura de useLiveQuery (listado vs detalle).
    notifyDentalEmrDbChanged('auth-same-db')
    return db
  }
  try {
    db.close()
  } catch {
    /* ignore */
  }
  db = new DentalDatabase(nextName)
  registerDentalDatabaseHooks(db)
  notifyDentalEmrDbChanged('auth-rebind')
  return db
}

/**
 * Retira IndexedDB legacy DentalEMR_{userId}_{userId} cuando la base canónica
 * es distinta (p. ej. Superadmin → …_doctormauriciosoto@gmail.com).
 * No toca la base activa ni clinical-sync del servidor.
 */
export async function retireOrphanUuidDentalEmrDatabase(
  userId?: string | null,
  canonicalClinicId?: string | null,
): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  const uid = String(userId || '').trim()
  if (!uid) return
  const orphanName = orphanUuidDentalEmrDbName(uid)
  const canonicalName = resolveDentalEmrDbName(uid, canonicalClinicId)
  if (!canonicalName || orphanName === canonicalName) return

  if (db.name === orphanName) {
    try {
      db.close()
    } catch {
      /* ignore */
    }
    db = new DentalDatabase(canonicalName)
    registerDentalDatabaseHooks(db)
    notifyDentalEmrDbChanged('retire-orphan')
  }

  try {
    await Dexie.delete(orphanName)
  } catch {
    /* ignore — puede estar bloqueada por otra pestaña */
  }
}

export async function deleteAndResetDentalDatabase(): Promise<void> {
  const previousName = db.name
  try {
    db.close()
  } catch {
    /* ignore */
  }
  try {
    await Dexie.delete(previousName)
  } catch {
    /* ignore */
  }
  db = new DentalDatabase(resolveDentalEmrDbName('anon', 'none'))
  registerDentalDatabaseHooks(db)
  notifyDentalEmrDbChanged('reset')
}

/** Permite vaciar tablas inmutables (FEV / NC / outbox) en restauración o limpieza de prueba. */
let backupRestoreUnlock = false

export async function withBackupRestoreUnlock<T>(fn: () => Promise<T>): Promise<T> {
  backupRestoreUnlock = true
  try {
    return await fn()
  } finally {
    backupRestoreUnlock = false
  }
}

function registerDentalDatabaseHooks(database: DentalDatabase): void {
  if (hookedDatabases.has(database)) return
  hookedDatabases.add(database)

database.electronicInvoices.hook('deleting', (_primKey, _obj, transaction) => {
  if (backupRestoreUnlock) return
  transaction.abort()
  throw new Error(CREDIT_NOTE_IMMUTABILITY_MESSAGE)
})

database.electronicInvoices.hook('updating', (mods, _primKey, obj, transaction) => {
  if (backupRestoreUnlock) return
  const previous = obj as ElectronicInvoice
  const next = { ...previous, ...(mods as Partial<ElectronicInvoice>) }
  try {
    assertElectronicInvoiceMutableUpdate(previous, next)
  } catch (error) {
    transaction.abort()
    throw error
  }
})

database.electronicCreditNotes.hook('deleting', (_primKey, _obj, transaction) => {
  if (backupRestoreUnlock) return
  transaction.abort()
  throw new Error(CREDIT_NOTE_IMMUTABILITY_MESSAGE)
})

database.electronicCreditNotes.hook('updating', (_mods, _primKey, _obj, transaction) => {
  if (backupRestoreUnlock) return
  transaction.abort()
  throw new Error('Las notas crédito electrónicas son inmutables tras su emisión.')
})

database.syncOutbox.hook('deleting', (_primKey, obj, transaction) => {
  if (backupRestoreUnlock) return
  const entry = obj as SyncOutboxEntry
  if (
    entry.entityType === 'electronic_invoice' ||
    entry.entityType === 'electronic_credit_note'
  ) {
    transaction.abort()
    throw new Error(CREDIT_NOTE_IMMUTABILITY_MESSAGE)
  }
})

database.syncOutbox.hook('updating', (_mods, _primKey, obj, transaction) => {
  if (backupRestoreUnlock) return
  const previous = obj as SyncOutboxEntry
  if (
    previous.entityType === 'electronic_invoice' ||
    previous.entityType === 'electronic_credit_note'
  ) {
    transaction.abort()
    throw new Error('La cola de sincronización solo admite inserciones (CREATE) de facturación.')
  }
})

function dexieLookupKey(id: string | number): number | string {
  const value = String(id)
  if (/^\d+$/.test(value)) return Number.parseInt(value, 10)
  return value
}

function stampClinicalSyncOnCreate(obj: {
  syncId?: string
  clinicId?: string
  pendingSync?: boolean
}): void {
  if (!obj.syncId) {
    const assigned = assignPatientSyncId(obj.syncId)
    obj.syncId = assigned.syncId
  }
  if (backupRestoreUnlock || isApplyingRemotePull() || isClinicalSyncSuppressed()) return
  const clinicId = getCurrentClinicId()
  if (!clinicId) return
  obj.pendingSync = true
  obj.clinicId = clinicId
  notifyClinicalRecordDirty()
}

function stampClinicalSyncOnUpdate(
  mods: Record<string, unknown>,
  obj: { syncId?: string; clinicId?: string },
): void {
  if (!obj.syncId && mods.syncId == null) mods.syncId = assignPatientSyncId(obj.syncId).syncId
  if (backupRestoreUnlock || isApplyingRemotePull() || isClinicalSyncSuppressed()) return
  const clinicId = getCurrentClinicId()
  if (!clinicId) return
  if (!('pendingSync' in mods)) mods.pendingSync = true
  if (mods.clinicId == null) mods.clinicId = clinicId
  if (mods.pendingSync === true) notifyClinicalRecordDirty()
}

database.patients.hook('creating', (_primKey, obj) => {
  stampClinicalSyncOnCreate(obj as Patient)
})

database.patients.hook('updating', (mods, _primKey, obj) => {
  stampClinicalSyncOnUpdate(mods as Record<string, unknown>, obj as Patient)
})

database.appointments.hook('creating', (_primKey, obj) => {
  stampClinicalSyncOnCreate(obj as Appointment)
})

database.appointments.hook('updating', (mods, _primKey, obj) => {
  const appointment = obj as Appointment
  const next = mods as Partial<Appointment> & Record<string, unknown>
  stampClinicalSyncOnUpdate(next, appointment)
  const patientId = (next.patientId as string | undefined) ?? appointment.patientId
  if (patientId && !next.patientSyncId && !appointment.patientSyncId) {
    return db.patients.get(dexieLookupKey(patientId)).then((patient) => {
      if (patient?.syncId) next.patientSyncId = patient.syncId
    })
  }
  return undefined
})

database.clinicalRecords.hook('creating', (_primKey, obj) => {
  stampClinicalSyncOnCreate(obj as ClinicalRecord)
})

database.clinicalRecords.hook('updating', (mods, _primKey, obj) => {
  const previous = obj as ClinicalRecord
  const patch = mods as Partial<ClinicalRecord>
  if (Array.isArray(patch.evolutionNotes)) {
    patch.evolutionNotes = preserveEvolutionWorkflowStatus(
      previous.evolutionNotes,
      patch.evolutionNotes,
    ) as ClinicalRecord['evolutionNotes']
  }
  const next = { ...previous, ...patch }
  if (!backupRestoreUnlock && !shouldReplaceClinicalDocument(previous, next)) {
    throw new Error(
      'La historia clínica firmada es un documento legal y no puede reemplazarse por una versión vacía o sin firma.',
    )
  }
  stampClinicalSyncOnUpdate(mods as Record<string, unknown>, previous)
})

database.odontograms.hook('creating', (_primKey, obj) => {
  stampClinicalSyncOnCreate(obj as OdontogramData)
})

database.odontograms.hook('updating', (mods, _primKey, obj) => {
  stampClinicalSyncOnUpdate(mods as Record<string, unknown>, obj as OdontogramData)
})

database.diagnosticAids.hook('creating', (_primKey, obj) => {
  stampClinicalSyncOnCreate(obj as DiagnosticAid)
})

database.diagnosticAids.hook('updating', (mods, _primKey, obj) => {
  stampClinicalSyncOnUpdate(mods as Record<string, unknown>, obj as DiagnosticAid)
})

  database.rips_queue.hook('creating', (_primKey, obj) => {
    const row = obj as RipsQueueEntry & { clinicId?: string }
    if (!row.clinicId) {
      const clinicId = getCurrentClinicId()
      if (clinicId) row.clinicId = clinicId
    }
  })
  database.electronicInvoices.hook('creating', (_primKey, obj) => {
    const row = obj as ElectronicInvoice & { clinicId?: string }
    if (!row.clinicId) {
      const clinicId = getCurrentClinicId()
      if (clinicId) row.clinicId = clinicId
    }
  })
}

registerDentalDatabaseHooks(db)

async function seedDefaultColumns(): Promise<void> {
  const count = await db.scheduleColumns.count()
  if (count > 0) return

  const { DEFAULT_SCHEDULE_COLUMN_IDS } = await import('@/utils/healAgendaColumns')
  const now = new Date().toISOString()
  const defaults = [
    { id: DEFAULT_SCHEDULE_COLUMN_IDS[0], name: 'Silla 1', order: 0 },
    { id: DEFAULT_SCHEDULE_COLUMN_IDS[1], name: 'Silla 2', order: 1 },
    { id: DEFAULT_SCHEDULE_COLUMN_IDS[2], name: 'Consultorio 3', order: 2 },
  ]

  const clinicId = (() => {
    try {
      return getCurrentClinicId() || undefined
    } catch {
      return undefined
    }
  })()
  for (const col of defaults) {
    await db.scheduleColumns.add({
      ...col,
      syncId: col.id,
      clinicId,
      createdAt: now,
      updatedAt: now,
      pendingSync: Boolean(clinicId),
    })
  }

  try {
    const { healOrphanAgendaColumnIds } = await import('@/utils/healAgendaColumns')
    await healOrphanAgendaColumnIds()
  } catch {
    /* no bloquear seed */
  }
}

async function ensureUserCredentials(userId: string, password: string): Promise<void> {
  const existing = await db.userCredentials.get(userId)
  if (existing) return
  await seedUserCredentials(userId, password)
}

/** Usuarios demo, credenciales y columnas por defecto */
export async function seedDemoData(): Promise<void> {
  const userCount = await db.users.count()
  if (userCount === 0) {
    await db.users.bulkAdd([
      {
        id: 'user-demo-001',
        email: 'odontologo@clinica.co',
        firstName: 'María',
        lastName: 'González',
        documentType: 'CC',
        documentNumber: '1234567890',
        role: 'odontologo',
        clinicName: 'Clínica Dental Sonrisa',
        clinicId: 'user-demo-admin',
        isClinicOwner: false,
        providerNit: '900123456-1',
        repsCode: '6800103898-01',
        repsStatus: 'activo',
        rethusNumber: '438265',
        rethusStatus: 'activo',
        thsSpecialty: 'odontologia_general',
        rehusSpecialty: 'odontologia_general',
        repsEnabledSpecialties: ['odontologia_general'],
        perfilFiscal: 'Obligado_FEV',
      },
      {
        id: 'user-demo-admin',
        email: 'admin@clinica.co',
        firstName: 'Carlos',
        lastName: 'Administrador',
        documentType: 'CC',
        documentNumber: '9876543210',
        role: 'admin',
        clinicName: 'Clínica Dental Sonrisa',
        clinicId: 'user-demo-admin',
        isClinicOwner: true,
        providerNit: '900123456-1',
        repsCode: '6800103898-01',
        repsStatus: 'activo',
        thsSpecialty: 'odontologia_general',
        perfilFiscal: 'Obligado_FEV',
      },
    ])
  }

  const adminExists = await db.users.get('user-demo-admin')
  if (!adminExists) {
    await db.users.add({
      id: 'user-demo-admin',
      email: 'admin@clinica.co',
      firstName: 'Carlos',
      lastName: 'Administrador',
      documentType: 'CC',
      documentNumber: '9876543210',
      role: 'admin',
      clinicName: 'Clínica Dental Sonrisa',
      clinicId: 'user-demo-admin',
      isClinicOwner: true,
      providerNit: '900123456-1',
      repsCode: '6800103898-01',
      repsStatus: 'activo',
      perfilFiscal: 'Obligado_FEV',
    })
  }

  await ensureUserCredentials('user-demo-001', DEMO_DEFAULT_PASSWORD)
  await ensureUserCredentials('user-demo-admin', DEMO_DEFAULT_PASSWORD)

  await seedDefaultColumns()
  await seedCatalogsIfEmpty()
  await seedDemoDentalServices()

  if (!import.meta.env.DEV) return
  // `has_cleared_test_data` en localStorage: nunca reinsertar pacientes ficticios al recargar.
  if (isAutoTestSeedDisabled()) return

  try {
    const patientCount = await db.patients.count()
    if (patientCount > 0) return
    const { seedTestClinicalAndBillingData } = await import('./seed-test-data')
    await withClinicalSyncSuppressed(() => seedTestClinicalAndBillingData())
  } catch (error) {
    console.error('No se pudo cargar datos de prueba clínicos/facturación:', error)
  }
}

async function seedDemoDentalServices(): Promise<void> {
  const clinicNit = '900123456'
  const serviceId = `svc:${clinicNit}:TATUAJE_DENTAL`
  const existing = await db.dentalServices.get(serviceId)
  if (existing) return

  const now = new Date().toISOString()
  await db.dentalServices.add({
    id: serviceId,
    organizationId: clinicNit,
    internalCode: 'TATUAJE_DENTAL',
    name: 'Tatuaje Dental',
    description: 'Procedimiento estético sin código CUPS obligatorio para RIPS.',
    category: 'otro',
    cupsCode: null,
    requiereCupsRips: false,
    cupsHomologo: null,
    defaultPrice: 150000,
    currency: 'COP',
    isActive: true,
    createdAt: now,
    updatedAt: now,
  })

  await db.dentalServiceSpecialties.add({
    id: dentalServiceSpecialtyId(serviceId, 'odontologia_general'),
    serviceId,
    rehusSpecialtyId: 'odontologia_general',
    createdAt: now,
  })
}

