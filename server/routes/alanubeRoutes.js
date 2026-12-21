/**
 * Rutas del emisor electrónico DIAN (COL v1).
 * Montaje: app.use('/api/alanube', alanubeRoutes)
 */
import { Router } from 'express'
import { verificarToken } from '../middleware/tenantAuth.middleware.js'
import { exigirPermiso, esTitularDeClinica, esSuperAdminSesion } from '../middleware/exigirPermiso.js'
import { resolveAlanubeClinicContext } from '../services/alanubeClinicaResolve.js'
import {
  consultarAdquiriente,
  emitirFacturaElectronica,
  emitirNotaCredito,
  alanubeEnvActual,
  getConfiguracion,
  guardarConfiguracionYRegistrarEmpresa,
  listarFacturas,
  procesarWebhook,
  sincronizarFactura,
  verifyWebhookSecret,
} from '../services/alanubeService.js'

const router = Router()

async function clinicaFromReq(req) {
  const resolved = await resolveAlanubeClinicContext(req)
  return resolved
}

function sendError(res, error) {
  const status = Number(error?.status) || (error?.code === 'NOT_FOUND' ? 404 : 400)
  return res.status(status).json({
    success: false,
    ok: false,
    error: error?.message || 'No se pudo completar la operación del emisor electrónico DIAN.',
    code: error?.code || undefined,
  })
}

/** Webhook público e idempotente (antes del auth). */
router.post('/webhook', async (req, res, next) => {
  try {
    if (!verifyWebhookSecret(req)) {
      return res.status(401).json({ success: false, ok: false, error: 'Webhook no autorizado.' })
    }
    const result = await procesarWebhook(req.body || {})
    return res.json({ success: true, ok: true, ...result })
  } catch (error) {
    return next(error)
  }
})

router.use(verificarToken)

router.get('/config', exigirPermiso(['TITULAR', 'COLABORADOR_ADMIN', 'admin', 'odontologo']), async (req, res, next) => {
  try {
    const resolved = await clinicaFromReq(req)
    const config = await getConfiguracion(resolved.clinicaId)
    return res.json({
      success: true,
      ok: true,
      config,
      ambiente_operacion: alanubeEnvActual(),
      clinica_id: resolved.clinicaId,
      clinicas: resolved.clinicas,
      requiere_selector: resolved.requiereSelector,
    })
  } catch (error) {
    return sendError(res, error)
  }
})

router.put('/config', exigirPermiso(['TITULAR', 'COLABORADOR_ADMIN', 'admin']), async (req, res, next) => {
  try {
    if (!esSuperAdminSesion(req.user) && !esTitularDeClinica(req.user) && req.user?.rol !== 'COLABORADOR_ADMIN') {
      return res.status(403).json({
        success: false,
        ok: false,
        error: 'Solo el titular o administrador de la clínica puede configurar el emisor electrónico DIAN.',
      })
    }
    const resolved = await clinicaFromReq(req)
    const result = await guardarConfiguracionYRegistrarEmpresa(resolved.clinicaId, req.body || {})
    return res.json({
      success: true,
      ok: true,
      ...result,
      clinica_id: resolved.clinicaId,
      clinicas: resolved.clinicas,
      requiere_selector: resolved.requiereSelector,
    })
  } catch (error) {
    return sendError(res, error)
  }
})

router.get('/adquiriente', async (req, res, next) => {
  try {
    const tipoDocumento = req.query.tipoDocumento || req.query.identificationType
    const numeroDocumento = req.query.numeroDocumento || req.query.identificationNumber
    const data = await consultarAdquiriente(tipoDocumento, numeroDocumento)
    return res.json({ success: true, ok: true, adquiriente: data })
  } catch (error) {
    return sendError(res, error)
  }
})

router.post('/facturas', async (req, res, next) => {
  try {
    const resolved = await clinicaFromReq(req)
    const body = req.body || {}
    const result = await emitirFacturaElectronica({
      clinicaId: resolved.clinicaId,
      usuarioId: req.user?.id,
      pacienteId: body.pacienteId || body.paciente_id,
      historiaClinicaId: body.historiaClinicaId || body.historia_clinica_id || null,
      reciboCajaId: body.reciboCajaId || body.recibo_caja_id || null,
      items: body.items || [],
      medioPago: body.medioPago || body.medio_pago || 'contado',
      observaciones: body.observaciones || '',
      customer: body.customer || body.adquiriente || {},
      ripsCuv: body.ripsCuv || body.rips_cuv || null,
    })
    return res.status(201).json({ success: true, ok: true, ...result })
  } catch (error) {
    return sendError(res, error)
  }
})

router.get('/facturas', async (req, res, next) => {
  try {
    const resolved = await clinicaFromReq(req)
    const facturas = await listarFacturas(resolved.clinicaId, {
      pacienteId: req.query.pacienteId || req.query.paciente_id,
      estado: req.query.estado,
      limit: req.query.limit,
    })
    return res.json({ success: true, ok: true, facturas })
  } catch (error) {
    return sendError(res, error)
  }
})

router.post('/facturas/:id/sincronizar', async (req, res, next) => {
  try {
    const resolved = await clinicaFromReq(req)
    const factura = await sincronizarFactura(resolved.clinicaId, req.params.id)
    return res.json({ success: true, ok: true, factura })
  } catch (error) {
    return sendError(res, error)
  }
})

router.post('/facturas/:id/nota-credito', async (req, res, next) => {
  try {
    const resolved = await clinicaFromReq(req)
    const result = await emitirNotaCredito({
      clinicaId: resolved.clinicaId,
      facturaId: req.params.id,
      motivo: req.body?.motivo || req.body?.reason || '',
      items: req.body?.items || [],
    })
    return res.status(201).json({ success: true, ok: true, ...result })
  } catch (error) {
    return sendError(res, error)
  }
})

export default router
