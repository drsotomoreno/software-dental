import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildKioskIntakeSignature,
  isPlaceholderPatientKey,
  isTabletAnamnesis,
  tabletAnswersToAnamnesis,
} from './kioskIntakeBridge.js'

test('nuevo-paciente no es un id de ficha', () => {
  assert.equal(isPlaceholderPatientKey('nuevo-paciente'), true)
  assert.equal(isPlaceholderPatientKey('identificacion:nuevo-paciente'), true)
  assert.equal(isPlaceholderPatientKey('kiosk-6aa160d5-d505-4fb1-b5e0-7bf06fd52a14'), false)
})

test('los no de la tableta quedan como no reporta sin borrar el motivo', () => {
  const next = tabletAnswersToAnamnesis(
    { chiefComplaint: 'Dolor en 36', systemicDiseases: [], criticalMedications: [], allergies: { medications: '', anesthesia: '', other: '' } },
    {
      hasDiabetes: false,
      hasHypertension: false,
      takesAnticoagulants: false,
      allergicToMedication: false,
    },
  )
  assert.equal(next.chiefComplaint, 'Dolor en 36')
  assert.equal(next.allergiesNoReporta, true)
  assert.equal(next.systemicDiseasesNoReporta, true)
  assert.equal(next.currentMedicationsNoReporta, true)
  assert.deepEqual(next.systemicDiseases, [])
})

test('un sí de la tableta marca la enfermedad y no pisa un no reporta ajeno', () => {
  const next = tabletAnswersToAnamnesis(
    { systemicDiseases: ['Asma / EPOC'], allergies: { medications: 'Penicilina', anesthesia: '', other: '' } },
    { hasDiabetes: true, hasHypertension: false, takesAnticoagulants: true, allergicToMedication: true },
  )
  assert.ok(next.systemicDiseases.includes('Diabetes mellitus'))
  assert.ok(next.systemicDiseases.includes('Asma / EPOC'))
  assert.equal(next.systemicDiseasesNoReporta, false)
  assert.equal(next.allergies.medications, 'Penicilina')
  assert.equal(next.allergiesNoReporta, false)
  assert.ok(next.criticalMedications.includes('Anticoagulantes o antiagregantes plaquetarios'))
})

test('la firma del intake apunta al paciente, no a la evolución', () => {
  const stamp = buildKioskIntakeSignature({
    signature: '/api/drive/file/abc?mimeType=image%2Fjpeg',
    datos: { firstName: 'Kevin sneider', lastName: 'Vera galvis', documentNumber: '1007898294' },
    signedAt: '2026-12-03T16:38:42.957Z',
  })
  assert.equal(stamp.signerName, 'Kevin sneider Vera galvis')
  assert.equal(stamp.signerDocument, '1007898294')
  assert.equal(stamp.signerIsGuardian, false)
  assert.match(stamp.patientSignatureDataUrl, /^\/api\/drive\/file\//)
})

test('detecta el anamnesis corto de la tableta', () => {
  assert.equal(isTabletAnamnesis({ hasDiabetes: false, allergicToMedication: false }), true)
  assert.equal(isTabletAnamnesis({ chiefComplaint: 'dolor' }), false)
})
