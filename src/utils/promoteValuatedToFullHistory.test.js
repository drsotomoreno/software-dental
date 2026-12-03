import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

// buildPromoteClinicalForm vive en TS; validamos el puente + guards de fuente.
const {
  tabletAnswersToAnamnesis,
  mergeKioskIntakeIntoClinicalForm,
} = require('../../shared/kioskIntakeBridge.js')

test('promote form conserva presupuesto y mergea no-reporta de tableta', () => {
  const clinical = {
    anamnesis: {
      chiefComplaint: 'Control',
      allergies: { medications: '', anesthesia: '', other: '' },
      systemicDiseases: [],
      criticalMedications: [],
      allergiesNoReporta: false,
      systemicDiseasesNoReporta: false,
      currentMedicationsNoReporta: false,
    },
    budgetItems: [{ procedure: 'Resina', unitPrice: 120000, quantity: 1 }],
    budget: { total: 120000 },
  }
  // Ya hay anamnesis clínica con motivo → no pisa con tableta.
  const withContent = mergeKioskIntakeIntoClinicalForm(
    { anamnesis: { hasDiabetes: false, allergicToMedication: false } },
    clinical,
  )
  assert.equal(withContent.anamnesis.chiefComplaint, 'Control')
  assert.equal(withContent.budgetItems.length, 1)

  // Sin contenido clínico → tableta rellena no reporta.
  const empty = {
    anamnesis: {
      chiefComplaint: '',
      allergies: { medications: '', anesthesia: '', other: '' },
      systemicDiseases: [],
      criticalMedications: [],
    },
    budgetItems: clinical.budgetItems,
  }
  const filled = mergeKioskIntakeIntoClinicalForm(
    {
      anamnesis: {
        hasDiabetes: false,
        hasHypertension: false,
        takesAnticoagulants: false,
        allergicToMedication: false,
      },
    },
    empty,
  )
  assert.equal(filled.anamnesis.allergiesNoReporta, true)
  assert.equal(filled.budgetItems[0].procedure, 'Resina')
})

test('Nuevo Paciente ya no rechaza solo con Ya existe un paciente', () => {
  const src = readFileSync(join(root, 'src/pages/NewPatientPage.tsx'), 'utf8')
  assert.match(src, /promoteValuatedToFullHistory/)
  assert.match(src, /unida al paciente que ya estaba registrado/)
  assert.doesNotMatch(
    src,
    /if \(existing\) \{\s*setError\('Ya existe un paciente con este número de documento\.'\)/,
  )
})

test('PatientDetailPage usa promote atómico al pasar a historia', () => {
  const src = readFileSync(join(root, 'src/pages/PatientDetailPage.tsx'), 'utf8')
  assert.match(src, /promoteValuatedToFullHistory/)
  assert.match(src, /handleConvertToFullHistory/)
})

test('tabletAnswersToAnamnesis marca no reporta en los no', () => {
  const next = tabletAnswersToAnamnesis(
    { chiefComplaint: '', systemicDiseases: [], criticalMedications: [], allergies: { medications: '', anesthesia: '', other: '' } },
    {
      hasDiabetes: false,
      hasHypertension: false,
      takesAnticoagulants: false,
      allergicToMedication: false,
    },
  )
  assert.equal(next.allergiesNoReporta, true)
  assert.equal(next.systemicDiseasesNoReporta, true)
  assert.equal(next.currentMedicationsNoReporta, true)
})
