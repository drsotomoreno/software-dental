import assert from 'node:assert/strict'
import test from 'node:test'
import {
  alanubeComoFacturaRips,
  alinearFacturaAlanubeConPaciente,
  cufeDesdeFacturasAlanube,
  facturaAlanubeListaParaRips,
  numeroCompletoAlanube,
} from './alanubeRipsBridgeCore.js'
import { RIPS_FEV_NUMERO_PATTERN } from '../../shared/ripsStructureValidation.js'

const aceptada = {
  id: 'fe-1',
  clinica_id: 'c1',
  paciente_id: '02a18140-75a6-46ee-ba7c-fed23b6f4d05',
  historia_clinica_id: 'hc-1',
  prefijo: 'SETP',
  numero: 992209948,
  cufe: 'CUFE-ALANUBE-1',
  estado: 'ACCEPTED_WITH_OBSERVATIONS',
  subtotal: 80000,
  total_iva: 0,
  total: 80000,
}

test('arma el número FEV Alanube y exige CUFE aceptado', () => {
  assert.equal(numeroCompletoAlanube(aceptada), 'SETP992209948')
  assert.equal(RIPS_FEV_NUMERO_PATTERN.test('SETP992209948'), true)
  assert.equal(facturaAlanubeListaParaRips(aceptada), true)
  assert.equal(facturaAlanubeListaParaRips({ ...aceptada, estado: 'REJECTED' }), false)
  assert.equal(
    facturaAlanubeListaParaRips({ ...aceptada, estado: 'SENT', estado_dian: 'ACCEPTED' }),
    true,
  )
  assert.equal(alanubeComoFacturaRips(aceptada)?.cufe, 'CUFE-ALANUBE-1')
  assert.deepEqual(alanubeComoFacturaRips(aceptada)?.clinicalRecordIds, ['hc-1'])
})

test('elige el CUFE Alanube por id o numFactura', () => {
  const otra = { ...aceptada, id: 'fe-2', numero: 1, cufe: 'CUFE-OTRA' }
  assert.equal(cufeDesdeFacturasAlanube([otra, aceptada], { facturaId: 'fe-1' }), 'CUFE-ALANUBE-1')
  assert.equal(cufeDesdeFacturasAlanube([otra, aceptada], { numFactura: 'SETP992209948' }), 'CUFE-ALANUBE-1')
})

test('alinea el UUID Alanube con el id Dexie del paciente', () => {
  const mapped = alanubeComoFacturaRips(aceptada)
  const aligned = alinearFacturaAlanubeConPaciente(mapped, { id: 12, syncId: aceptada.paciente_id })
  assert.equal(aligned.patientId, '12')
})
