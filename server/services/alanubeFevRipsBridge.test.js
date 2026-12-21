import assert from 'node:assert/strict'
import test from 'node:test'
import { deflateRawSync } from 'node:zlib'
import {
  extraerXmlDesdeZip,
  facturaAlanubeAceptada,
  facturaAlanubeElegibleParaRips,
  hidratarSobreFevDesdeAlanube,
  numeroCompletoFactura,
} from './alanubeFevRipsBridge.js'
import { canalDeEnvio } from './sisproMuvService.js'

function zipStored(filename, content) {
  const name = Buffer.from(filename)
  const data = Buffer.from(content)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(0, 8)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(name.length, 26)
  return Buffer.concat([local, name, data])
}

function zipDeflate(filename, content) {
  const name = Buffer.from(filename)
  const raw = Buffer.from(content)
  const data = deflateRawSync(raw)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(8, 8)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(raw.length, 22)
  local.writeUInt16LE(name.length, 26)
  return Buffer.concat([local, name, data])
}

test('acepta FEV Alanube con CUFE y arma prefijo+número', () => {
  assert.equal(numeroCompletoFactura({ prefijo: 'SETP', numero: 992209948 }), 'SETP992209948')
  assert.equal(
    facturaAlanubeAceptada({ estado: 'ACCEPTED_WITH_OBSERVATIONS', cufe: 'abc' }),
    true,
  )
  assert.equal(facturaAlanubeAceptada({ estado: 'REJECTED', cufe: 'abc' }), false)
})

test('en producción una FEV SETP no alimenta FEV-RIPS y la fila se conserva', () => {
  const prev = process.env.ALANUBE_ENV
  const sandbox = {
    prefijo: 'SETP',
    numero: 992122682,
    cufe: 'CUFE-SANDBOX',
    estado: 'ACCEPTED',
    ambiente: 'sandbox',
  }
  process.env.ALANUBE_ENV = 'sandbox'
  assert.equal(facturaAlanubeElegibleParaRips(sandbox), true)
  process.env.ALANUBE_ENV = 'production'
  assert.equal(facturaAlanubeAceptada(sandbox), true)
  assert.equal(facturaAlanubeElegibleParaRips(sandbox), false)
  assert.equal(
    facturaAlanubeElegibleParaRips({
      prefijo: 'FE',
      numero: 10,
      cufe: 'CUFE-REAL',
      estado: 'ACCEPTED',
      ambiente: 'production',
    }),
    true,
  )
  process.env.ALANUBE_ENV = prev
})

test('extrae XML de ZIP stored y deflate', () => {
  const xml = '<AttachedDocument>ok</AttachedDocument>'
  assert.equal(extraerXmlDesdeZip(zipStored('ad1.xml', xml)), xml)
  assert.equal(extraerXmlDesdeZip(zipDeflate('fv.xml', xml)), xml)
})

test('no hidrata un paquete sin factura', async () => {
  const envelope = { rips: { numFactura: null, usuarios: [] }, cufe: '', xmlFevFile: '' }
  const out = await hidratarSobreFevDesdeAlanube(envelope, { clinicId: 'clinica-1' }, {
    withPg: async () => {
      throw new Error('no debe consultar Postgres')
    },
  })
  assert.equal(out, envelope)
  assert.equal(canalDeEnvio(out), 'sin_factura')
})

test('completa XML FEV desde xml_url de facturas_electronicas', async () => {
  const xml = '<Invoice>dian</Invoice>'
  const envelope = {
    cufe: 'CUFE-1',
    xmlFevFile: '',
    rips: { numFactura: 'SETP992209948', usuarios: [] },
  }
  const out = await hidratarSobreFevDesdeAlanube(
    envelope,
    { clinicId: 'clinica-1' },
    {
      withPg: async (fn) =>
        fn({
          query: async () => ({
            rows: [
              {
                id: 'fe-1',
                prefijo: 'SETP',
                numero: 992209948,
                cufe: 'CUFE-1',
                estado: 'ACCEPTED',
                xml_url: 'https://example-bucket.s3.amazonaws.com/fv.xml',
              },
            ],
          }),
        }),
      fetchImpl: async () => ({
        ok: true,
        arrayBuffer: async () => Buffer.from(xml),
      }),
    },
  )
  assert.equal(out.cufe, 'CUFE-1')
  assert.equal(out.xmlFevFile, xml)
  assert.equal(canalDeEnvio(out), 'fev')
})

test('extrae XML si attachedDocument viene en ZIP', async () => {
  const xml = '<AttachedDocument>ad</AttachedDocument>'
  const zip = zipStored('ad.xml', xml)
  const envelope = { cufe: 'CUFE-AD', rips: { numFactura: 'SETP2', usuarios: [] } }
  const out = await hidratarSobreFevDesdeAlanube(
    envelope,
    { clinicId: 'clinica-1' },
    {
      withPg: async (fn) =>
        fn({
          query: async () => ({
            rows: [
              {
                prefijo: 'SETP',
                numero: 2,
                cufe: 'CUFE-AD',
                estado: 'ACCEPTED',
                xml_url: '',
                attached_document_url: 'https://example-bucket.s3.amazonaws.com/ad.zip',
              },
            ],
          }),
        }),
      fetchImpl: async () => ({ ok: true, arrayBuffer: async () => zip }),
    },
  )
  assert.equal(out.xmlFevFile, xml)
})

test('usa attachedDocument o ZIP si xml_url no entrega XML', async () => {
  const xml = '<AttachedDocument>zip</AttachedDocument>'
  const zip = zipStored('ad.xml', xml)
  const envelope = { cufe: 'CUFE-2', rips: { numFactura: 'SETP1', usuarios: [] } }
  const out = await hidratarSobreFevDesdeAlanube(
    envelope,
    { clinica_id: 'clinica-1' },
    {
      withPg: async (fn) =>
        fn({
          query: async () => ({
            rows: [
              {
                prefijo: 'SETP',
                numero: 1,
                cufe: 'CUFE-2',
                estado: 'ACCEPTED',
                xml_url: 'https://example-bucket.s3.amazonaws.com/missing.xml',
                zip_url: 'https://api.alegra.com/e-provider/col/v1/files/download?token=abc',
              },
            ],
          }),
        }),
      fetchImpl: async (url) => {
        if (String(url).includes('missing.xml')) return { ok: false, arrayBuffer: async () => Buffer.alloc(0) }
        return { ok: true, arrayBuffer: async () => zip }
      },
    },
  )
  assert.equal(out.xmlFevFile, xml)
})
