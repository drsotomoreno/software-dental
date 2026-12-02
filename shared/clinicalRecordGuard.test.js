import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clinicalFormHasContent,
  isBlankClinicalShell,
  mergeSignedEvolutionNotes,
  preserveEvolutionWorkflowStatus,
  formDropsPopulatedSections,
  preservePopulatedClinicalSections,
  shouldPersistClinicalDraft,
  shouldReplaceClinicalDocument,
} from './clinicalRecordGuard.js'

const signedAt = '2026-10-23T18:40:00.000Z'

function signedHistory(updatedAt = signedAt) {
  return {
    syncId: 'rec-nicolas',
    updatedAt,
    payload: {
      patientId: '42',
      isLocked: true,
      isSigned: true,
      signedAt,
      contentHash: 'hash-historia-nicolas',
      anamnesis: { chiefComplaint: 'Dolor en molar 16' },
      findings: 'Caries profunda',
      diagnoses: [{ code: 'K02.1', description: 'Caries' }],
      evolutionNotes: [
        {
          id: 'evo-1',
          procedure: 'Resina',
          clinicalNote: 'Se realizó obturación.',
          isLocked: true,
          signedAt,
          contentHash: 'hash-evo',
        },
      ],
      informedConsent: { textAccepted: true, signedAt, professionalSignatureDataUrl: 'data:image/png;base64,firma' },
      treatingDentistSignature: {
        signedAt,
        signatureDataUrl: 'data:image/png;base64,tratante',
        professionalName: 'Odontólogo tratante',
      },
    },
  }
}

function blankHistory(updatedAt) {
  return {
    syncId: 'rec-nicolas',
    updatedAt,
    payload: {
      patientId: '42',
      isLocked: false,
      isSigned: false,
      signedAt: '',
      contentHash: '',
      anamnesis: { chiefComplaint: '', currentIllness: '' },
      findings: '',
      diagnoses: [],
      evolutionNotes: [],
      informedConsent: { textAccepted: false, professionalLicense: '1097106893' },
      treatingDentistSignature: null,
    },
  }
}

test('una copia en blanco más nueva no reemplaza la historia firmada', () => {
  const signed = signedHistory('2026-10-23T18:40:00.000Z')
  const blank = blankHistory('2026-10-24T13:05:00.000Z')
  assert.equal(shouldReplaceClinicalDocument(signed, blank), false)
})

test('la historia firmada recupera el lugar de una copia en blanco más nueva', () => {
  const signed = signedHistory('2026-10-23T18:40:00.000Z')
  const blank = blankHistory('2026-10-24T13:05:00.000Z')
  assert.equal(shouldReplaceClinicalDocument(blank, signed), true)
})

test('la firma del tratante sin cierre RIPS también queda protegida', () => {
  const signed = {
    updatedAt: '2026-10-23T18:40:00.000Z',
    isLocked: false,
    isSigned: true,
    signedAt,
    contentHash: 'hash-tratante',
    anamnesis: { chiefComplaint: 'Control' },
    treatingDentistSignature: {
      signedAt,
      signatureDataUrl: 'data:image/png;base64,tratante',
    },
  }
  const blank = blankHistory('2026-10-24T13:05:00.000Z').payload
  assert.equal(shouldReplaceClinicalDocument(signed, { ...blank, updatedAt: '2026-10-24T13:05:00.000Z' }), false)
})

test('un borrador con anamnesis no se pierde contra un formulario vacío más nuevo', () => {
  const draft = {
    updatedAt: '2026-10-23T19:00:00.000Z',
    clinicalDraft: {
      anamnesis: { chiefComplaint: 'Dolor' },
      evolutionNotes: [{ id: 'evo-1', procedure: 'Resina', clinicalNote: 'Hecho', isLocked: true, signedAt, contentHash: 'h' }],
    },
  }
  const empty = {
    updatedAt: '2026-10-24T08:00:00.000Z',
    clinicalDraft: {
      anamnesis: { chiefComplaint: '' },
      diagnoses: [],
      evolutionNotes: [],
      informedConsent: { professionalLicense: '1097106893' },
    },
  }
  assert.equal(isBlankClinicalShell(empty), true)
  assert.equal(shouldReplaceClinicalDocument(draft, empty), false)
  assert.equal(shouldReplaceClinicalDocument(empty, draft), true)
  assert.equal(shouldPersistClinicalDraft(draft.clinicalDraft, empty.clinicalDraft), false)
})

test('mismo contentHash del cliente no permite alterar hallazgos de una historia firmada', () => {
  const older = signedHistory('2026-10-23T18:40:00.000Z')
  const newer = signedHistory('2026-10-23T19:40:00.000Z')
  newer.payload = {
    ...newer.payload,
    contentHash: older.payload.contentHash,
    findings: 'Caries profunda y fistula',
  }
  // Sello recalculado: el núcleo clínico cambió → hard reject (Res. 839).
  assert.equal(shouldReplaceClinicalDocument(older, newer), false)
  assert.equal(shouldReplaceClinicalDocument(newer, older), false)
})

test('dos historias firmadas con el mismo sello clínico siguen la fecha', () => {
  const older = signedHistory('2026-10-23T18:40:00.000Z')
  const newer = signedHistory('2026-10-23T19:40:00.000Z')
  assert.equal(shouldReplaceClinicalDocument(older, newer), true)
  assert.equal(shouldReplaceClinicalDocument(newer, older), false)
})

test('firmar un formulario vacío no borra la historia que ya tenía contenido', () => {
  const full = {
    updatedAt: '2026-10-23T18:00:00.000Z',
    isSigned: false,
    isLocked: false,
    anamnesis: { chiefComplaint: 'Dolor' },
    evolutionNotes: [{ id: 'evo-1', procedure: 'Resina', clinicalNote: 'Hecho' }],
  }
  const emptySigned = {
    updatedAt: '2026-10-24T15:00:00.000Z',
    isSigned: true,
    isLocked: false,
    signedAt,
    contentHash: 'hash-vacio',
    anamnesis: { chiefComplaint: '' },
    evolutionNotes: [],
    treatingDentistSignature: {
      signedAt,
      signatureDataUrl: 'data:image/png;base64,tratante',
    },
  }
  assert.equal(shouldReplaceClinicalDocument(full, emptySigned), false)
})

test('otro hash firmado no reescribe el documento legal ya guardado', () => {
  const original = signedHistory('2026-10-23T18:40:00.000Z')
  const rewritten = signedHistory('2026-10-24T13:05:00.000Z')
  rewritten.payload = {
    ...rewritten.payload,
    contentHash: 'otro-hash',
    anamnesis: { chiefComplaint: 'Texto distinto' },
  }
  assert.equal(shouldReplaceClinicalDocument(original, rewritten), false)
})

test('la plantilla periodontal vacía no cuenta como historia clínica', () => {
  const shell = {
    specializedAnnexes: {
      periodontics: {
        teeth: [
          {
            number: 16,
            clinicalStatus: 'presente',
            mobility: 0,
            furcation: '0',
            sites: { mb: { pbs: null, mg: null, bop: false, plaque: false } },
          },
        ],
        treatmentPlan: [
          { procedure: 'Instrucción de higiene oral, control de placa, RAR', status: 'pendiente' },
          { procedure: 'Cirugía periodontal / regenerativa', status: 'pendiente' },
          { procedure: 'Soporte periodontal (mantenimiento)', status: 'pendiente' },
        ],
      },
    },
    informedConsent: { professionalLicense: '1097106893' },
  }
  assert.equal(isBlankClinicalShell(shell), true)
})

test('un formulario más nuevo no borra la evolución que ya estaba guardada', () => {
  const withVisit = {
    updatedAt: '2026-10-23T22:40:27.226Z',
    valuationConsent: { consentimientoValoracionAceptado: true },
    evolutionNotes: [
      {
        id: 'rips-visit',
        procedure: 'Ortodoncia correctiva con aparatos fijos',
        clinicalNote: 'Atención del 23 de octubre',
        cupsCode: '391402',
      },
    ],
    diagnoses: [{ code: 'K07.4', description: 'Maloclusión, no especificada', type: 'principal' }],
  }
  const newerShell = {
    updatedAt: '2026-10-24T15:17:02.651Z',
    valuationConsent: { consentimientoValoracionAceptado: true },
    evolutionNotes: [],
    diagnoses: [],
    anamnesis: { chiefComplaint: '' },
  }
  assert.equal(shouldReplaceClinicalDocument(withVisit, newerShell), false)
  assert.equal(shouldReplaceClinicalDocument(newerShell, withVisit), true)
})

test('un autoguardado no reabre una evolución ya cerrada para RIPS', () => {
  const saved = [
    {
      id: 'evo-1',
      procedure: 'Resina',
      clinicalNote: 'Se realizó obturación.',
      workflowStatus: 'CLOSED',
      isLocked: true,
      signedAt,
      contentHash: 'hash-evo',
    },
  ]
  const autosave = [
    {
      id: 'evo-1',
      procedure: 'Resina',
      clinicalNote: 'Se realizó obturación.',
      isLocked: true,
      signedAt,
      contentHash: 'hash-evo',
    },
  ]
  const merged = mergeSignedEvolutionNotes(saved, autosave)
  assert.equal(merged[0].workflowStatus, 'CLOSED')
  assert.equal(merged[0].clinicalNote, 'Se realizó obturación.')
  const preserved = preserveEvolutionWorkflowStatus(saved, [
    { id: 'evo-1', procedure: 'Resina', clinicalNote: 'Nota en borrador' },
  ])
  assert.equal(preserved[0].workflowStatus, 'CLOSED')
  assert.equal(preserved[0].clinicalNote, 'Nota en borrador')
})

test('el presupuesto de ortodoncia cuenta como contenido clínico legal', () => {
  assert.equal(
    clinicalFormHasContent({
      orthodonticsBudget: {
        active: true,
        initialInstallment: { quantity: 1, unitPrice: 1_500_000 },
        controls: { quantity: 18, unitPrice: 180_000 },
        retainers: { quantity: 1, unitPrice: 400_000 },
      },
    }),
    true,
  )
  assert.equal(
    clinicalFormHasContent({
      orthodonticsBudget: {
        active: true,
        initialInstallment: { quantity: 1, unitPrice: 0 },
        controls: { quantity: 0, unitPrice: 0 },
        retainers: { quantity: 0, unitPrice: 0 },
      },
    }),
    false,
  )
  assert.equal(
    shouldPersistClinicalDraft(null, {
      orthodonticsBudget: {
        active: true,
        initialInstallment: { quantity: 1, unitPrice: 1_500_000 },
        controls: { quantity: 18, unitPrice: 180_000 },
        retainers: { quantity: 1, unitPrice: 400_000 },
      },
    }),
    true,
  )
  assert.equal(
    shouldPersistClinicalDraft(
      {
        orthodonticsBudget: {
          active: true,
          initialInstallment: { quantity: 1, unitPrice: 1_500_000 },
          controls: { quantity: 18, unitPrice: 180_000 },
          retainers: { quantity: 1, unitPrice: 400_000 },
        },
      },
      { anamnesis: { chiefComplaint: '' }, diagnoses: [], evolutionNotes: [] },
    ),
    false,
  )
})

test('una copia más nueva sin presupuesto no reemplaza la que sí lo tiene', () => {
  const withBudget = {
    syncId: 'rec-maria',
    updatedAt: '2026-11-05T14:00:00.000Z',
    payload: {
      patientId: '7',
      anamnesis: { chiefComplaint: 'Dolor' },
      budgetItems: [{ id: 'b1', procedure: 'Resina 16', unitPrice: 180_000, quantity: 1 }],
      budget: { subtotal: 180_000, discount: 0, total: 180_000, currency: 'COP' },
      paymentControl: [{ id: 'p1', amount: 50_000, paymentDate: '2026-11-06' }],
    },
  }
  const newerWithoutBudget = {
    syncId: 'rec-maria',
    updatedAt: '2026-11-10T16:00:00.000Z',
    payload: {
      patientId: '7',
      anamnesis: { chiefComplaint: 'Dolor y sensibilidad' },
      budgetItems: [],
      budget: { subtotal: 0, discount: 0, total: 0, currency: 'COP' },
      paymentControl: [],
    },
  }
  assert.equal(shouldReplaceClinicalDocument(withBudget, newerWithoutBudget), false)
  assert.equal(shouldReplaceClinicalDocument(newerWithoutBudget, withBudget), true)
})

test('un refresco a medias no borra diagnósticos ni presupuesto ya guardados', () => {
  const stored = {
    anamnesis: { chiefComplaint: 'Apiñamiento' },
    diagnoses: [{ code: 'K07.3', description: 'Anomalías de la posición del diente' }],
    treatmentPlan: [{ id: 'p1', procedure: 'Control', unitPrice: 100_000, quantity: 1 }],
    budgetItems: [{ id: 'b1', procedure: 'Control de ortodoncia', unitPrice: 100_000, quantity: 1 }],
    findings: 'Clase I',
  }
  const shell = {
    anamnesis: { chiefComplaint: '' },
    diagnoses: [],
    treatmentPlan: [],
    budgetItems: [],
    findings: '',
    orthodonticsBudget: {
      active: true,
      initialInstallment: { quantity: 1, unitPrice: 1_000_000 },
    },
  }
  assert.equal(formDropsPopulatedSections(stored, shell), true)
  const kept = preservePopulatedClinicalSections(stored, shell)
  assert.equal(kept.diagnoses.length, 1)
  assert.equal(kept.diagnoses[0].code, 'K07.3')
  assert.equal(kept.budgetItems[0].procedure, 'Control de ortodoncia')
  assert.equal(kept.treatmentPlan.length, 1)
  assert.equal(kept.anamnesis.chiefComplaint, 'Apiñamiento')
  assert.equal(kept.findings, 'Clase I')
  assert.equal(kept.orthodonticsBudget.initialInstallment.unitPrice, 1_000_000)

  const edited = {
    ...stored,
    diagnoses: [{ code: 'K02.1', description: 'Caries de la dentina' }],
  }
  const replaced = preservePopulatedClinicalSections(stored, edited)
  assert.equal(replaced.diagnoses[0].code, 'K02.1')
})

test('revisión más alta no pisa si deja secciones y baja la riqueza clínica', () => {
  const prev = {
    clinicalRevision: 3,
    updatedAt: '2026-12-01T22:08:00.000Z',
    valuationDraft: {
      anamnesis: { chiefComplaint: 'valoración' },
      treatmentPlan: [{ procedure: 'Carilla estética directa en resina', cupsCode: '997206' }],
      diagnoses: [{ code: 'K02.1', description: 'Caries' }],
    },
  }
  const next = {
    clinicalRevision: 940,
    updatedAt: '2026-12-01T22:29:00.000Z',
    valuationDraft: {
      anamnesis: { chiefComplaint: '' },
      treatmentPlan: [],
      diagnoses: [],
      valuationConsent: { consentimientoValoracionAceptado: true },
    },
  }
  assert.equal(shouldReplaceClinicalDocument(prev, next), false)
})

test('revisión más alta sí pasa si no empobrece la ficha', () => {
  const prev = {
    clinicalRevision: 3,
    valuationDraft: {
      anamnesis: { chiefComplaint: 'valoración' },
      treatmentPlan: [{ procedure: 'Carilla', cupsCode: '997206' }],
    },
  }
  const next = {
    clinicalRevision: 4,
    valuationDraft: {
      anamnesis: { chiefComplaint: 'valoración actualizada' },
      treatmentPlan: [{ procedure: 'Carilla estética directa en resina', cupsCode: '997206' }],
      diagnoses: [{ code: 'K02.1', description: 'Caries' }],
    },
  }
  assert.equal(shouldReplaceClinicalDocument(prev, next), true)
})
