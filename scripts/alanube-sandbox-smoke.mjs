#!/usr/bin/env node
/**
 * Smoke Sandbox Alanube: empresa emisora + emisión FE + sync.
 * Usa ALANUBE_* y DATABASE_URL del entorno (p. ej. EC2 .env + token inyectado).
 *
 * Uso:
 *   node scripts/alanube-sandbox-smoke.mjs
 *   node scripts/alanube-sandbox-smoke.mjs --cleanup
 */
import 'dotenv/config'
import {
  ALANUBE_SANDBOX_RESOLUTION,
  ALANUBE_SANDBOX_TESTSET_GOVERNMENT_ID,
  emitirFacturaElectronica,
  extractAlanubeCompanyId,
  getAlanubeConfigFromEnv,
  guardarConfiguracionYRegistrarEmpresa,
  maskAlanubeToken,
  sincronizarFactura,
} from '../server/services/alanubeService.js'
import { withPgClientInteractive } from '../server/services/durableStore.js'

const cleanup = process.argv.includes('--cleanup')

function log(msg, extra) {
  if (extra !== undefined) console.log(msg, typeof extra === 'string' ? extra : JSON.stringify(extra))
  else console.log(msg)
}

async function alanubeFetch(path, { method = 'GET', body } = {}) {
  const { baseUrl, token } = getAlanubeConfigFromEnv()
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let parsed = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = text
  }
  return { ok: res.ok, status: res.status, body: parsed }
}

async function ensureClinicAndPatient(client) {
  let clinicaId = null
  const clin = await client.query(
    `SELECT id::text AS id, nombre FROM clinicas ORDER BY created_at NULLS LAST LIMIT 1`,
  )
  if (clin.rows[0]) {
    clinicaId = clin.rows[0].id
    log('clinic_existing', { id: clinicaId, nombre: clin.rows[0].nombre })
  } else {
    const created = await client.query(
      `INSERT INTO clinicas (nombre)
       VALUES ('Alanube Sandbox Test Clinic')
       RETURNING id::text AS id`,
    )
    clinicaId = created.rows[0].id
    log('clinic_created', { id: clinicaId })
  }

  let pacienteId = null
  const pac = await client.query(
    `SELECT id::text AS id
       FROM pacientes
      WHERE clinica_id::text = $1::text AND deleted_at IS NULL
      LIMIT 1`,
    [clinicaId],
  )
  if (pac.rows[0]) {
    pacienteId = pac.rows[0].id
    log('patient_existing', { id: pacienteId })
  } else {
    const created = await client.query(
      `INSERT INTO pacientes (
          clinica_id, tipo_documento, numero_documento, nombres, apellidos,
          fecha_nacimiento, sexo
        ) VALUES (
          $1::uuid, 'CC', '222222222222', 'Paciente', 'Sandbox Alanube',
          '1990-01-15', 'M'
        )
        RETURNING id::text AS id`,
      [clinicaId],
    )
    pacienteId = created.rows[0].id
    log('patient_created', { id: pacienteId })
  }

  return { clinicaId, pacienteId }
}

async function main() {
  const { baseUrl, token, env } = getAlanubeConfigFromEnv()
  log('alanube_env', env)
  log('alanube_base', baseUrl)
  log('alanube_token', maskAlanubeToken(token))
  if (!token) {
    console.error('Falta ALANUBE_RESELLER_TOKEN')
    process.exit(1)
  }

  // 1) Empresa Sandbox: reutilizar la existente del token o crear/actualizar
  const listed = await alanubeFetch('/companies?limit=5')
  const companies = Array.isArray(listed.body?.companies) ? listed.body.companies : []
  log('companies_listed', companies.length)
  let companyId = companies[0]?.id || null
  if (companyId) {
    const detail = await alanubeFetch(`/companies/${encodeURIComponent(companyId)}`)
    companyId = extractAlanubeCompanyId(detail.body) || companyId
    log('company_reuse', { id: companyId, name: detail.body?.company?.name || companies[0]?.name })
  } else {
    const created = await alanubeFetch('/companies', {
      method: 'POST',
      body: {
        name: 'Historia Dental Sandbox SAS',
        tradeName: 'Historia Dental Sandbox',
        identification: '900559088',
        dv: '2',
        type: 'associated',
        useAlegraCertificate: true,
        organizationType: 1,
        identificationType: '31',
        regimeCode: 'R-99-PN',
        email: 'sandbox@mihistoriadental.com',
        economicActivities: ['8621'],
        address: {
          address: 'Cra. 13 #12-12',
          city: '11001',
          department: '11',
          country: 'CO',
        },
      },
    })
    if (!created.ok) {
      console.error('POST /companies failed', created.status, JSON.stringify(created.body).slice(0, 500))
      process.exit(1)
    }
    companyId = extractAlanubeCompanyId(created.body)
    log('company_created', { id: companyId })
  }

  // Completar datos mínimos para emitir
  const patched = await alanubeFetch(`/companies/${encodeURIComponent(companyId)}`, {
    method: 'PATCH',
    body: {
      name: 'Historia Dental Sandbox SAS',
      email: 'sandbox@mihistoriadental.com',
      organizationType: 1,
      identificationType: '31',
      regimeCode: 'R-99-PN',
      useAlegraCertificate: true,
      economicActivities: ['8621'],
      address: {
        address: 'Cra. 13 #12-12',
        city: '11001',
        department: '11',
        country: 'CO',
      },
    },
  })
  log('company_patch_http', patched.status)
  if (!patched.ok) {
    console.error('PATCH company failed', JSON.stringify(patched.body).slice(0, 500))
  }

  // Set de pruebas FE (idempotente: puede fallar si ya está autorizado)
  const testSet = await alanubeFetch('/test-sets', {
    method: 'POST',
    body: {
      type: 'invoices',
      governmentId: ALANUBE_SANDBOX_TESTSET_GOVERNMENT_ID,
      company: { id: companyId },
    },
  })
  log('testset_http', testSet.status)
  if (!testSet.ok) {
    log('testset_note', JSON.stringify(testSet.body).slice(0, 300))
  } else {
    log('testset_ok', {
      id: testSet.body?.id || testSet.body?.testSet?.id,
      status: testSet.body?.status || testSet.body?.legalStatus,
    })
  }

  const { clinicaId, pacienteId } = await withPgClientInteractive(ensureClinicAndPatient)

  const saved = await guardarConfiguracionYRegistrarEmpresa(clinicaId, {
    alanube_company_id: companyId,
    nit: '900559088',
    dv: '2',
    razon_social: 'Historia Dental Sandbox SAS',
    tipo_persona: 'JURIDICA',
    regimen_tributario: 'NO_RESPONSABLE',
    responsabilidad_fiscal: 'R-99-PN',
    prefijo_fe: ALANUBE_SANDBOX_RESOLUTION.prefix,
    resolucion_numero: ALANUBE_SANDBOX_RESOLUTION.resolutionNumber,
    rango_desde: ALANUBE_SANDBOX_RESOLUTION.minNumber,
    rango_hasta: ALANUBE_SANDBOX_RESOLUTION.maxNumber,
    fecha_desde: ALANUBE_SANDBOX_RESOLUTION.startDate,
    fecha_hasta: ALANUBE_SANDBOX_RESOLUTION.endDate,
    // Evitar Regla 90 (numeración ya usada en Sandbox DIAN): slot único por ejecución.
    consecutivo_actual: Number(process.env.ALANUBE_SMOKE_CONSECUTIVO) ||
      (ALANUBE_SANDBOX_RESOLUTION.minNumber + (Date.now() % 4000000)),
    servicios_salud_excluidos_iva: true,
    email: 'sandbox@mihistoriadental.com',
    skipType: true,
  })

  log('config_saved', {
    clinica_id: saved.config?.clinica_id,
    alanube_company_id: saved.config?.alanube_company_id,
    company_status: saved.config?.company_status,
    prefijo_fe: saved.config?.prefijo_fe,
    consecutivo_actual: saved.config?.consecutivo_actual,
  })

  // 2) Emitir FE de prueba
  let emission
  try {
    emission = await emitirFacturaElectronica({
      clinicaId,
      pacienteId,
      items: [
        {
          cups: '890203',
          description: 'Consulta de primera vez por odontología general',
          quantity: 1,
          unitPrice: 80000,
        },
      ],
      medioPago: 'contado',
      observaciones: 'Smoke Sandbox mihistoriadental — no producción',
      customer: {
        tipoDocumento: 'CC',
        numeroDocumento: '222222222222',
        name: 'Paciente Sandbox Alanube',
        email: 'paciente.sandbox@mihistoriadental.com',
      },
    })
  } catch (err) {
    log('emit_error', {
      code: err?.code,
      message: err?.message,
      facturaId: err?.facturaId || null,
    })
    if (err?.facturaId) {
      const row = await withPgClientInteractive(async (client) => {
        const { rows } = await client.query(
          `SELECT id::text, estado, error_mensaje, cufe, alanube_invoice_id
             FROM facturas_electronicas WHERE id::text = $1::text`,
          [err.facturaId],
        )
        return rows[0] || null
      })
      log('factura_failed_row', row)
    }
    if (!cleanup) process.exit(1)
  }

  if (emission?.factura) {
    log('emit_ok', {
      id: emission.factura.id,
      prefijo: emission.factura.prefijo,
      numero: emission.factura.numero,
      estado: emission.factura.estado,
      estado_dian: emission.factura.estado_dian,
      alanube_invoice_id: emission.factura.alanube_invoice_id,
      cufe: emission.factura.cufe ? `${String(emission.factura.cufe).slice(0, 12)}…` : null,
      xml_url: Boolean(emission.factura.xml_url),
      pdf_url: Boolean(emission.factura.pdf_url),
      iva_meta: emission.meta,
    })

    if (emission.factura.alanube_invoice_id) {
      const synced = await sincronizarFactura(clinicaId, emission.factura.id)
      log('sync_ok', {
        estado: synced.estado,
        estado_dian: synced.estado_dian,
        cufe: synced.cufe ? `${String(synced.cufe).slice(0, 12)}…` : null,
        xml_url: Boolean(synced.xml_url),
        pdf_url: Boolean(synced.pdf_url),
      })
    }

    const persisted = await withPgClientInteractive(async (client) => {
      const { rows } = await client.query(
        `SELECT id::text, prefijo, numero, estado, estado_dian,
                alanube_invoice_id, cufe IS NOT NULL AS has_cufe,
                xml_url IS NOT NULL AS has_xml, pdf_url IS NOT NULL AS has_pdf,
                payload_enviado IS NOT NULL AS has_payload,
                respuesta_alanube IS NOT NULL AS has_respuesta,
                error_mensaje, total_iva, total
           FROM facturas_electronicas WHERE id::text = $1::text`,
        [emission.factura.id],
      )
      return rows[0]
    })
    log('factura_persisted', persisted)
  }

  if (cleanup && emission?.factura?.id) {
    await withPgClientInteractive(async (client) => {
      await client.query(`DELETE FROM facturas_electronicas WHERE id::text = $1::text`, [
        emission.factura.id,
      ])
      // No borramos clinica_alanube_config: deja company_id útil para siguientes pruebas.
    })
    log('cleanup_factura', emission.factura.id)
  }

  log('smoke_done')
}

main().catch((err) => {
  console.error(err?.stack || err?.message || err)
  process.exit(1)
})
