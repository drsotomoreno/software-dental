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
  extractAlanubeDocumentFiles,
  extractAlanubeInvoiceId,
  interpretAlanubeInvoiceError,
  isAlanubeSignedUrlExpired,
  buildAlanubeInvoiceCompany,
  esCompanyIdSandbox,
  esFacturaSandbox,
  mapCompanyPayloadFromConfig,
  mapOdontologyItemsToAlanube,
  mapRemoteInvoiceState,
  normalizeAlanubeBaseUrl,
  shouldApplyWebhookUpdate,
  shouldHydrateAlanubeInvoice,
  verifyWebhookSecret,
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
    'WAITING_RESPONSE',
  )
  assert.equal(shouldHydrateAlanubeInvoice({ status: 'WAITING_RESPONSE', files: { zip: null } }), true)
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
  assert.match(sql, /direccion_fiscal/)
  assert.match(sql, /departamento_codigo/)
  assert.match(sql, /ciudad_codigo/)
  assert.match(sql, /email_fiscal/)
  assert.match(sql, /ciiu/)
  assert.match(sql, /ambiente/)
  assert.match(sql, /technical_key/)
  assert.match(sql, /alanube_company_id_sandbox/)
  assert.match(sql, /UPPER\(BTRIM\(COALESCE\(prefijo, ''\)\)\) = 'SETP'/)
  assert.match(sql, /zip_url/)
  assert.match(sql, /attached_document_url/)
  assert.doesNotMatch(sql, /REFERENCES historias_clinicas/)
})

function fakeAlanubeJwt(expUnix) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ exp: expUnix })).toString('base64url')
  return `${header}.${payload}.sig`
}

test('extractAlanubeDocumentFiles: zip/xml/attachedDocument y rechazo solo xml', () => {
  const accepted = extractAlanubeDocumentFiles({
    invoice: { id: '01ABC' },
    files: {
      xml: 'https://example.com/fv.xml',
      attachedDocument: 'https://example.com/ad.xml',
      zip: 'https://api.alegra.com/e-provider/col/v1/files/download?token=abc',
    },
  })
  assert.equal(accepted.xml, 'https://example.com/fv.xml')
  assert.equal(accepted.attachedDocument, 'https://example.com/ad.xml')
  assert.match(accepted.zip, /files\/download/)

  const rejected = extractAlanubeDocumentFiles({
    files: { xml: 'https://example.com/rejected.xml', zip: null },
  })
  assert.equal(rejected.xml, 'https://example.com/rejected.xml')
  assert.equal(rejected.zip, null)
  assert.equal(rejected.pdf, null)
})

test('isAlanubeSignedUrlExpired usa exp del token ZIP (60 min)', () => {
  const fresh = `https://api.alegra.com/e-provider/col/v1/files/download?token=${fakeAlanubeJwt(Math.floor(Date.now() / 1000) + 3600)}`
  const stale = `https://api.alegra.com/e-provider/col/v1/files/download?token=${fakeAlanubeJwt(Math.floor(Date.now() / 1000) - 10)}`
  assert.equal(isAlanubeSignedUrlExpired(fresh), false)
  assert.equal(isAlanubeSignedUrlExpired(stale), true)
  assert.equal(isAlanubeSignedUrlExpired(null), true)
})

test('webhook COL valida header fijo x-api-key', () => {
  const prevName = process.env.ALANUBE_WEBHOOK_HEADER_NAME
  const prevSecret = process.env.ALANUBE_WEBHOOK_SECRET
  const prevValue = process.env.ALANUBE_WEBHOOK_HEADER_VALUE
  process.env.ALANUBE_WEBHOOK_HEADER_NAME = 'x-api-key'
  process.env.ALANUBE_WEBHOOK_SECRET = 'ticket-5739-secret'
  process.env.ALANUBE_WEBHOOK_HEADER_VALUE = ''
  assert.equal(verifyWebhookSecret({ headers: { 'x-api-key': 'ticket-5739-secret' } }), true)
  assert.equal(verifyWebhookSecret({ headers: { 'x-api-key': 'otro' } }), false)
  assert.equal(verifyWebhookSecret({ headers: {} }), false)
  if (prevName == null) delete process.env.ALANUBE_WEBHOOK_HEADER_NAME
  else process.env.ALANUBE_WEBHOOK_HEADER_NAME = prevName
  if (prevSecret == null) delete process.env.ALANUBE_WEBHOOK_SECRET
  else process.env.ALANUBE_WEBHOOK_SECRET = prevSecret
  if (prevValue == null) delete process.env.ALANUBE_WEBHOOK_HEADER_VALUE
  else process.env.ALANUBE_WEBHOOK_HEADER_VALUE = prevValue
})

test('persona natural puede registrar compañía sin DV explícito y con datos fiscales', () => {
  const payload = mapCompanyPayloadFromConfig({
    nit: '79904620',
    dv: '',
    razon_social: 'Mauricio Soto Ruiz',
    tipo_persona: 'NATURAL',
    regimen_tributario: 'ORDINARIO',
    direccion_fiscal: 'Calle 10 # 20-30',
    departamento_codigo: '11',
    ciudad_codigo: '11001',
    pais: 'CO',
    email_fiscal: 'factura@clinica.test',
    telefono: '3001234567',
    ciiu: '8621',
  })
  assert.equal(payload.organizationType, 2)
  assert.equal(payload.identificationType, '13')
  assert.equal(payload.dv.length, 1)
  assert.equal(payload.name, 'Mauricio Soto Ruiz')
  assert.equal(payload.address.address, 'Calle 10 # 20-30')
  assert.equal(payload.address.city, '11001')
  assert.equal(payload.address.department, '11')
  assert.equal(payload.email, 'factura@clinica.test')
  assert.equal(payload.phone, '3001234567')
  assert.deepEqual(payload.economicActivities, ['8621'])
  assert.notEqual(payload.address.address, 'Cra. 13 #12-12')
})

test('persona natural con DV se registra como NIT y rechaza dirección de relleno', () => {
  const payload = mapCompanyPayloadFromConfig({
    nit: '79904620',
    dv: '4',
    razon_social: 'Mauricio Soto Ruiz',
    tipo_persona: 'NATURAL',
    regimen_tributario: 'ORDINARIO',
    responsabilidad_fiscal: 'O-13;O-15',
    direccion_fiscal: 'Calle 10 # 20-30',
    departamento_codigo: '11',
    ciudad_codigo: '11001',
    pais: 'CO',
    email_fiscal: 'factura@clinica.test',
    telefono: '3001234567',
    ciiu: '8621',
  })
  assert.equal(payload.identificationType, '31')
  assert.equal(payload.organizationType, 2)
  assert.equal(payload.regimeCode, 'O-13;O-15')
  assert.throws(
    () =>
      mapCompanyPayloadFromConfig({
        nit: '79904620',
        razon_social: 'Mauricio Soto Ruiz',
        tipo_persona: 'NATURAL',
        regimen_tributario: 'ORDINARIO',
      }),
    (err) => err.code === 'VALIDATION',
  )
})

test('la FEV usa el correo y la dirección fiscal guardados', () => {
  const company = buildAlanubeInvoiceCompany({
    alanube_company_id: '01COMPANY',
    email_fiscal: 'factura@clinica.test',
    telefono: '3001234567',
    direccion_fiscal: 'Calle 10 # 20-30',
    departamento_codigo: '11',
    ciudad_codigo: '11001',
    pais: 'CO',
    ciiu: '8621',
  })
  assert.equal(company.email, 'factura@clinica.test')
  assert.equal(company.address.address, 'Calle 10 # 20-30')
  assert.equal(company.address.city, '11001')
})

test('SETP queda marcada como factura Sandbox', () => {
  assert.equal(esFacturaSandbox({ prefijo: 'SETP', numero: 992209948 }), true)
  assert.equal(esFacturaSandbox({ prefijo: 'SETP', numero: 992122682 }), true)
  assert.equal(esFacturaSandbox({ prefijo: 'FE', numero: 12, ambiente: 'production' }), false)
  assert.equal(esFacturaSandbox({ prefijo: 'FE', numero: 12, ambiente: 'sandbox' }), true)
  assert.equal(esCompanyIdSandbox('01M8Q0S17WG3RYR0N1SVPKVBG3'), true)
  assert.equal(esCompanyIdSandbox('01PRODUCCION'), false)
})

test('companies payload incluye webhooks COL con header fijo', () => {
  const prevUrl = process.env.ALANUBE_WEBHOOK_URL
  const prevSecret = process.env.ALANUBE_WEBHOOK_SECRET
  process.env.ALANUBE_WEBHOOK_URL = 'https://www.mihistoriadental.com/api/alanube/webhook'
  process.env.ALANUBE_WEBHOOK_SECRET = 'ticket-5739-secret'
  const payload = mapCompanyPayloadFromConfig({
    nit: '900559088',
    dv: '2',
    razon_social: 'Clinica Demo SAS',
    tipo_persona: 'JURIDICA',
    regimen_tributario: 'ORDINARIO',
    direccion_fiscal: 'Calle 10 # 20-30',
    departamento_codigo: '11',
    ciudad_codigo: '11001',
    pais: 'CO',
    email_fiscal: 'factura@clinica.test',
    telefono: '3001234567',
    ciiu: '8621',
  })
  assert.equal(payload.webhooks.invoices.emissionFinished.url, 'https://www.mihistoriadental.com/api/alanube/webhook')
  assert.equal(payload.webhooks.creditNotes.emissionFinished.headers['x-api-key'], 'ticket-5739-secret')
  assert.equal(payload.webhooks.general.governmentStatusChanged.status, 'active')
  if (prevUrl == null) delete process.env.ALANUBE_WEBHOOK_URL
  else process.env.ALANUBE_WEBHOOK_URL = prevUrl
  if (prevSecret == null) delete process.env.ALANUBE_WEBHOOK_SECRET
  else process.env.ALANUBE_WEBHOOK_SECRET = prevSecret
})
