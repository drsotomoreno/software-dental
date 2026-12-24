import assert from 'node:assert/strict'
import test from 'node:test'
import {
  camposObligatoriosFaltantes,
  dvObligatorio,
  etiquetaEmisorDian,
  etiquetaNombreEmisor,
  formularioEmisorListo,
} from './alanubeConfigForm.js'

const completo = {
  nit: '79904620',
  dv: '4',
  razon_social: 'Mauricio Soto',
  tipo_persona: 'NATURAL',
  pais: 'CO',
  prefijo_fe: 'SETP',
  resolucion_numero: '18760000001',
  direccion_fiscal: 'Calle 1 # 2-3',
  departamento_codigo: '11',
  ciudad_codigo: '11001',
  email_fiscal: 'factura@clinica.test',
  telefono: '3001234567',
  ciiu: '8621',
}

test('persona natural no exige DV y cambia la etiqueta del nombre', () => {
  assert.equal(dvObligatorio('NATURAL'), false)
  assert.equal(dvObligatorio('JURIDICA'), true)
  assert.equal(etiquetaNombreEmisor('NATURAL'), 'Nombre completo (persona natural)')
  assert.equal(etiquetaNombreEmisor('JURIDICA'), 'Razón social')
  assert.equal(etiquetaNombreEmisor(''), 'Nombre o razón social')
  assert.equal(dvObligatorio(''), false)
  assert.equal(formularioEmisorListo({ ...completo, dv: '' }), true)
  assert.equal(formularioEmisorListo({ ...completo, tipo_persona: 'JURIDICA', dv: '' }), false)
})

test('el estado del emisor no expone el proveedor', () => {
  assert.equal(etiquetaEmisorDian('', 'PENDING'), 'Sin registrar')
  assert.equal(etiquetaEmisorDian('01ABC', 'PENDING'), 'Pendiente')
  assert.equal(etiquetaEmisorDian('01ABC', 'ACTIVE'), 'Activo')
  assert.deepEqual(camposObligatoriosFaltantes({ ...completo, email_fiscal: '' }), ['email_fiscal'])
  assert.deepEqual(camposObligatoriosFaltantes({ ...completo, ciudad_codigo: '05001' }), ['ciudad_codigo'])
  assert.deepEqual(camposObligatoriosFaltantes({ ...completo, tipo_persona: '' }), ['tipo_persona'])
  assert.deepEqual(camposObligatoriosFaltantes({ ...completo, pais: '' }), ['pais'])
  assert.deepEqual(camposObligatoriosFaltantes({ ...completo, ciiu: '' }), ['ciiu'])
})
