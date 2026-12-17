/**
 * Pruebas Alanube Colombia — lógica pura (consecutivo, IVA, AEP, webhook).
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  assertAndNextConsecutivo,
  buildAlanubeCustomer,
  buildAlanubeResolution,
  extractAlanubeInvoiceId,
  interpretAlanubeInvoiceError,
  mapOdontologyItemsToAlanube,
  mapRemoteInvoiceState,
  normalizeAlanubeBaseUrl,
  shouldApplyWebhookUpdate,
} from './alanubeService.js'

const DIR = dirname(fileURLToPath(import.meta.url))
const MIGRATION = join(DIR, '../db/migrations/20261217120000_alanube_colombia_fe.sql')

test('normalizeAlanubeBaseUrl evita https://https:// y slash final', () => {
  assert.equal(
    normalizeAlanubeBaseUrl('https://https://sandbox-api.alegra.com/e-provider/col/v1/'),
    'https://sandbox-api.alegra.com/e-provider/col/v1',
  )
})

test('FOR UPDATE / consecutivo: incrementa atómicamente dentro del rango', () => {
  const first = assertAndNextConsecutivo({
    consecutivo_actual: 0,
    rango_desde: 100,
    rango_hasta: 200,
    prefijo_fe: 'SETT',
    resolucion_numero: '18760000001',
    fecha_desde: '2020-01-01',
    fecha_hasta: '2030-12-31',
  })
  assert.equal(first.numero, 100)
  assert.equal(first.prefijo, 'SETT')

  const second = assertAndNextConsecutivo({
    consecutivo_actual: 100,
    rango_desde: 100,
    rango_hasta: 200,
    prefijo_fe: 'SETT',
    resolucion_numero: '18760000001',
    fecha_desde: '2020-01-01',
    fecha_hasta: '2030-12-31',
  })
  assert.equal(second.numero, 101)
})

test('FOR UPDATE / consecutivo: agota rango y resolución vencida', () => {
  assert.throws(
    () =>
      assertAndNextConsecutivo({
        consecutivo_actual: 200,
        rango_desde: 100,
        rango_hasta: 200,
        prefijo_fe: 'SETT',
        resolucion_numero: '18760000001',
      }),
    (err) => err.code === 'RANGE_EXHAUSTED',
  )

  assert.throws(
    () =>
      assertAndNextConsecutivo(
        {
          consecutivo_actual: 1,
          rango_desde: 1,
          rango_hasta: 10,
          prefijo_fe: 'SETT',
          resolucion_numero: '18760000001',
          fecha_desde: '2019-01-01',
          fecha_hasta: '2019-12-31',
        },
        new Date('2024-06-01'),
      ),
    (err) => err.code === 'RESOLUTION_EXPIRED',
  )
})

test('exclusión de IVA en servicios de salud (default)', () => {
  const mapped = mapOdontologyItemsToAlanube(
    [
      { cups: '890203', description: 'Consulta odontología', quantity: 1, unitPrice: 80000 },
      { cups: '997102', description: 'Profilaxis', quantity: 2, unitPrice: 50000 },
    ],
    { serviciosSaludExcluidosIva: true },
  )
  assert.equal(mapped.subtotal, 180000)
  assert.equal(mapped.totalIva, 0)
  assert.equal(mapped.total, 180000)
  assert.ok(mapped.meta.every((m) => m.excludedIva === true))
  assert.ok(mapped.items.every((i) => i.taxes?.[0]?.taxPercentage === '0.00'))
  assert.equal(mapped.totalAmounts.taxTotal, 0)
  assert.equal(mapped.totalAmounts.payableTotal, 180000)
})

test('IVA 19% cuando servicios_salud_excluidos_iva=false o taxed=true', () => {
  const taxed = mapOdontologyItemsToAlanube(
    [{ code: 'INSUMO', description: 'Kit', quantity: 1, unitPrice: 100000, taxed: true }],
    { serviciosSaludExcluidosIva: true },
  )
  assert.equal(taxed.totalIva, 19000)
  assert.equal(taxed.total, 119000)

  const allTaxed = mapOdontologyItemsToAlanube(
    [{ code: 'X', description: 'Servicio', quantity: 1, unitPrice: 100000 }],
    { serviciosSaludExcluidosIva: false },
  )
  assert.equal(allTaxed.totalIva, 19000)
})

test('AEP6009 sincroniza existente; AEP6010 marca PROCESSING', () => {
  const a6009 = interpretAlanubeInvoiceError([{ code: 'AEP6009', message: 'already accepted' }])
  assert.equal(a6009.action, 'SYNC_EXISTING')
  assert.equal(a6009.estado, 'ACCEPTED')

  const a6010 = interpretAlanubeInvoiceError({ errors: [{ code: 'AEP6010', message: 'in process' }] })
  assert.equal(a6010.action, 'MARK_PROCESSING')
  assert.equal(a6010.estado, 'PROCESSING')
})

test('mapRemoteInvoiceState: SENT+ACCEPTED y WAITING_RESPONSE', () => {
  assert.deepEqual(mapRemoteInvoiceState({ status: 'SENT', legalStatus: 'ACCEPTED' }), {
    estado: 'ACCEPTED',
    estado_dian: 'ACCEPTED',
  })
  assert.equal(
    mapRemoteInvoiceState({ status: 'WAITING_RESPONSE' }).estado,
    'PROCESSING',
  )
})

test('webhook idempotente: no reaplica mismo veredicto', () => {
  const current = { estado: 'ACCEPTED', estado_dian: 'ACCEPTED', cufe: 'abc' }
  assert.equal(
    shouldApplyWebhookUpdate(current, { estado: 'ACCEPTED', estado_dian: 'ACCEPTED', cufe: 'abc' }),
    false,
  )
  assert.equal(
    shouldApplyWebhookUpdate(current, { estado: 'REJECTED', estado_dian: 'REJECTED', cufe: 'abc' }),
    true,
  )
})

test('buildAlanubeResolution completa campos Sandbox COL', () => {
  const prev = process.env.ALANUBE_ENV
  process.env.ALANUBE_ENV = 'sandbox'
  const res = buildAlanubeResolution({ prefijo_fe: 'SETP', resolucion_numero: '18760000001' })
  assert.equal(res.prefix, 'SETP')
  assert.equal(res.minNumber, 990000000)
  assert.ok(res.technicalKey)
  process.env.ALANUBE_ENV = prev
})

test('buildAlanubeCustomer usa identificación flat COL', () => {
  const c = buildAlanubeCustomer({
    tipoDocumento: 'CC',
    numeroDocumento: '222222222222',
    name: 'Paciente Prueba',
  })
  assert.equal(c.identificationType, '13')
  assert.equal(c.identificationNumber, '222222222222')
  assert.equal(c.organizationType, 2)
})

test('extractAlanubeInvoiceId lee id directo o desde URL S3 del XML', () => {
  assert.equal(extractAlanubeInvoiceId({ id: '01ABC' }), '01ABC')
  assert.equal(
    extractAlanubeInvoiceId({
      files: {
        xml: 'https://example.com/companies/X/invoices/01MA2693EZ49DHN45NJRQNFTAF/fv.xml?sig=1',
      },
    }),
    '01MA2693EZ49DHN45NJRQNFTAF',
  )
})

test('migración SQL define tablas, UNIQUE y checks', async () => {
  const sql = await readFile(MIGRATION, 'utf8')
  assert.match(sql, /CREATE TABLE IF NOT EXISTS clinica_alanube_config/)
  assert.match(sql, /CREATE TABLE IF NOT EXISTS facturas_electronicas/)
  assert.match(sql, /facturas_electronicas_clinica_prefijo_numero_key/)
  assert.match(sql, /idx_facturas_electronicas_clinica_id/)
  assert.match(sql, /idx_facturas_electronicas_paciente_id/)
  assert.match(sql, /idx_facturas_electronicas_estado/)
  assert.match(sql, /company_status IN \('PENDING', 'ACTIVE', 'SUSPENDED'\)/)
  assert.doesNotMatch(sql, /REFERENCES historias_clinicas/)
})
