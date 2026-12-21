/**
 * Conecta facturas_electronicas (Alanube) con CargarFevRips.
 * No altera CargarRipsSinFactura, recibos RC/FV, Bold ni WhatsApp.
 */
import { inflateRawSync } from 'node:zlib'
import { withPgClientInteractive } from './durableStore.js'
import { canalDeEnvio, leerXmlFev } from './sisproMuvService.js'
import { esAmbienteProduccion, esFacturaSandbox } from './alanubeService.js'

const ACCEPTED = new Set(['ACCEPTED', 'ACCEPTED_WITH_OBSERVATIONS'])
const FETCH_TIMEOUT_MS = 20_000

function texto(value) {
  return String(value ?? '').trim()
}

export function clinicaIdDeUsuario(user = {}) {
  return texto(user.clinica_id || user.clinicId || user.id)
}

export function numeroCompletoFactura(row = {}) {
  return `${texto(row.prefijo)}${texto(row.numero)}`.toUpperCase()
}

export function facturaAlanubeAceptada(row) {
  if (!row) return false
  const estado = texto(row.estado).toUpperCase()
  const dian = texto(row.estado_dian).toUpperCase()
  return Boolean(texto(row.cufe)) && (ACCEPTED.has(estado) || ACCEPTED.has(dian))
}

/** En producción, las FEV SETP/Sandbox quedan archivadas y no alimentan FEV-RIPS. */
export function facturaAlanubeElegibleParaRips(row) {
  if (!facturaAlanubeAceptada(row)) return false
  if (esAmbienteProduccion() && esFacturaSandbox(row)) return false
  return true
}

export function leerCufeSobre(envelope = {}) {
  return texto(envelope.cufe ?? envelope.CUFE ?? envelope.rips?.cufe ?? envelope.rips?.CUFE)
}

function urlPermitida(raw) {
  try {
    const url = new URL(String(raw || ''))
    if (url.protocol !== 'https:') return false
    const host = url.hostname.toLowerCase()
    if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')) return false
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) return false
    return true
  } catch {
    return false
  }
}

async function fetchBuffer(url, fetchImpl = fetch) {
  if (!urlPermitida(url)) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const response = await fetchImpl(url, { method: 'GET', redirect: 'follow', signal: controller.signal })
    if (!response.ok) return null
    const buf = Buffer.from(await response.arrayBuffer())
    return buf.length ? buf : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function pareceXml(buffer) {
  const head = buffer.subarray(0, 80).toString('utf8').trim()
  return head.startsWith('<')
}

/** Extrae el primer XML de un ZIP (stored o deflate). */
export function extraerXmlDesdeZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 30) return null
  let offset = 0
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) break
    const method = buffer.readUInt16LE(offset + 8)
    const compSize = buffer.readUInt32LE(offset + 18)
    const nameLen = buffer.readUInt16LE(offset + 26)
    const extraLen = buffer.readUInt16LE(offset + 28)
    const nameStart = offset + 30
    const dataStart = nameStart + nameLen + extraLen
    const dataEnd = dataStart + compSize
    if (dataEnd > buffer.length) break
    const name = buffer.subarray(nameStart, nameStart + nameLen).toString('utf8')
    const payload = buffer.subarray(dataStart, dataEnd)
    offset = dataEnd
    if (!/\.xml$/i.test(name) && !/xml/i.test(name)) continue
    try {
      const raw = method === 0 ? payload : method === 8 ? inflateRawSync(payload) : null
      if (raw && pareceXml(raw)) return raw.toString('utf8')
    } catch {
      /* siguiente entrada */
    }
  }
  return null
}

export async function descargarXmlFevDesdeFactura(row, deps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch
  const candidatos = [row?.xml_url, row?.attached_document_url].map(texto).filter(Boolean)
  for (const url of candidatos) {
    const buf = await fetchBuffer(url, fetchImpl)
    if (buf && pareceXml(buf)) return buf.toString('utf8')
    const fromZip = buf ? extraerXmlDesdeZip(buf) : null
    if (fromZip) return fromZip
  }
  const zipUrl = texto(row?.zip_url)
  if (zipUrl) {
    const zipBuf = await fetchBuffer(zipUrl, fetchImpl)
    const xml = zipBuf ? extraerXmlDesdeZip(zipBuf) : null
    if (xml) return xml
  }
  return null
}

function coincideNumero(row, numFactura) {
  const wanted = texto(numFactura).toUpperCase().replace(/[\s-]/g, '')
  if (!wanted) return false
  const full = numeroCompletoFactura(row)
  return full === wanted || texto(row.numero) === wanted || full.endsWith(wanted)
}

export async function buscarFacturaAlanubeParaRips(query = {}, deps = {}) {
  const clinicaId = texto(query.clinicaId)
  if (!clinicaId) return null
  const run = deps.withPg ?? withPgClientInteractive
  return run(async (client) => {
    const cufe = texto(query.cufe)
    if (cufe) {
      const byCufe = await client.query(
        `SELECT * FROM facturas_electronicas
          WHERE clinica_id::text = $1::text AND cufe::text = $2::text
          ORDER BY created_at DESC LIMIT 1`,
        [clinicaId, cufe],
      )
      if (byCufe.rows[0] && facturaAlanubeElegibleParaRips(byCufe.rows[0])) return byCufe.rows[0]
    }

    const facturaId = texto(query.facturaId)
    if (facturaId) {
      const byId = await client.query(
        `SELECT * FROM facturas_electronicas
          WHERE clinica_id::text = $1::text AND id::text = $2::text
          LIMIT 1`,
        [clinicaId, facturaId],
      )
      if (byId.rows[0] && facturaAlanubeElegibleParaRips(byId.rows[0])) return byId.rows[0]
    }

    const numFactura = texto(query.numFactura)
    if (numFactura) {
      const listed = await client.query(
        `SELECT * FROM facturas_electronicas
          WHERE clinica_id::text = $1::text
          ORDER BY created_at DESC
          LIMIT 80`,
        [clinicaId],
      )
      const match = listed.rows.find((row) => facturaAlanubeElegibleParaRips(row) && coincideNumero(row, numFactura))
      if (match) return match
    }

    const patientId = texto(query.patientId)
    const evolutionId = texto(query.evolutionId)
    if (patientId || evolutionId) {
      const params = [clinicaId]
      let sql = `SELECT * FROM facturas_electronicas WHERE clinica_id::text = $1::text`
      if (patientId) {
        params.push(patientId)
        sql += ` AND paciente_id::text = $${params.length}::text`
      }
      if (evolutionId) {
        params.push(evolutionId)
        sql += ` AND historia_clinica_id::text = $${params.length}::text`
      }
      sql += ` ORDER BY created_at DESC LIMIT 20`
      const listed = await client.query(sql, params)
      return listed.rows.find((row) => facturaAlanubeElegibleParaRips(row)) || null
    }

    return null
  })
}

/**
 * Completa CUFE/XML del sobre FEV desde facturas_electronicas.
 * Si el paquete no es FEV (sin CUFE ni XML), no toca el envío: CargarRipsSinFactura sigue igual.
 */
export async function hidratarSobreFevDesdeAlanube(envelope = {}, user = {}, deps = {}) {
  if (canalDeEnvio(envelope) !== 'fev') return envelope

  const cufeActual = leerCufeSobre(envelope)
  const xmlActual = leerXmlFev(envelope).trim()
  if (cufeActual && xmlActual) return envelope

  const clinicaId = clinicaIdDeUsuario(user)
  if (!clinicaId) return envelope

  let row = null
  try {
    row = await buscarFacturaAlanubeParaRips(
      {
        clinicaId,
        cufe: cufeActual,
        facturaId: envelope.facturaId || envelope.facturaElectronicaId || envelope.rips?.idFacturaElectronica,
        numFactura: envelope.rips?.numFactura,
        patientId: envelope.patientId,
        evolutionId: envelope.evolutionId,
      },
      deps,
    )
  } catch (error) {
    console.warn('[alanube-fev-rips] lookup omitido', {
      message: error instanceof Error ? error.message.slice(0, 200) : String(error),
    })
    return envelope
  }
  if (!row) return envelope

  const next = {
    ...envelope,
    rips: envelope.rips && typeof envelope.rips === 'object' ? { ...envelope.rips } : envelope.rips,
  }
  if (!cufeActual && texto(row.cufe)) next.cufe = texto(row.cufe)
  if (!xmlActual) {
    const xml = await descargarXmlFevDesdeFactura(row, deps)
    if (xml) next.xmlFevFile = xml
  }
  if (next.rips && typeof next.rips === 'object' && !texto(next.rips.numFactura)) {
    next.rips.numFactura = numeroCompletoFactura(row)
  }
  return next
}
