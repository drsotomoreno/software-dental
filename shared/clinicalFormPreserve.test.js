import test from 'node:test'
import assert from 'node:assert/strict'
import { keepRicherClinicalForm } from './clinicalFormPreserve.js'

test('no deja anamnesis en blanco si RDS ya tenía motivo', () => {
  const prev = { anamnesis: { chiefComplaint: 'Dolor 36' }, budgetItems: [] }
  const next = { anamnesis: { chiefComplaint: '' }, budgetItems: [] }
  const kept = keepRicherClinicalForm(prev, next)
  assert.equal(kept.anamnesis.chiefComplaint, 'Dolor 36')
})

test('traduce anamnesis corta de tableta si la entrante está vacía', () => {
  const prev = {
    anamnesis: {
      hasDiabetes: false,
      hasHypertension: false,
      takesAnticoagulants: false,
      allergicToMedication: false,
    },
    budgetItems: [],
  }
  const next = {
    anamnesis: {
      chiefComplaint: '',
      allergies: { medications: '', anesthesia: '', other: '' },
      systemicDiseases: [],
      criticalMedications: [],
    },
    budgetItems: [],
  }
  const kept = keepRicherClinicalForm(prev, next)
  assert.equal(kept.anamnesis.allergiesNoReporta, true)
  assert.equal(kept.anamnesis.systemicDiseasesNoReporta, true)
})

test('no deja presupuesto en blanco si RDS ya tenía ítems', () => {
  const prev = {
    anamnesis: {},
    budgetItems: [{ procedure: 'Profilaxis', unitPrice: 80000, quantity: 1 }],
    budget: { total: 80000, subtotal: 80000, discount: 0, currency: 'COP' },
  }
  const next = { anamnesis: {}, budgetItems: [], budget: { total: 0, subtotal: 0, discount: 0 } }
  const kept = keepRicherClinicalForm(prev, next)
  assert.equal(kept.budgetItems.length, 1)
  assert.equal(kept.budgetItems[0].procedure, 'Profilaxis')
})
