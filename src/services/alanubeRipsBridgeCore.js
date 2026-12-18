import { isAlanubeAcceptedEstado } from './alanubeEstadoUi.js'

export function numeroCompletoAlanube(factura) {
  return `${String(factura?.prefijo || '').trim()}${String(factura?.numero ?? '').trim()}`
}

export function facturaAlanubeListaParaRips(factura) {
  if (!factura) return false
  const aceptada =
    isAlanubeAcceptedEstado(factura.estado) || isAlanubeAcceptedEstado(factura.estado_dian)
  return aceptada && Boolean(String(factura.cufe || '').trim())
}

export function alanubeComoFacturaRips(factura) {
  if (!facturaAlanubeListaParaRips(factura)) return null
  const historiaId = String(factura.historia_clinica_id || '').trim()
  return {
    id: factura.id,
    invoiceNumber: numeroCompletoAlanube(factura),
    issueDate: String(factura.created_at || '').slice(0, 10) || new Date().toISOString().slice(0, 10),
    netPayable: Number(factura.total) || 0,
    status: 'accepted',
    cufe: String(factura.cufe || '').trim(),
    patientId: String(factura.paciente_id || ''),
    clinicalRecordIds: historiaId ? [historiaId] : [],
    items: [{ description: 'Factura electrónica DIAN' }],
  }
}

export function cufeDesdeFacturasAlanube(facturas, hints = {}) {
  const aceptadas = (facturas || []).filter((item) => {
    if ('estado' in item) return facturaAlanubeListaParaRips(item)
    return Boolean(String(item.cufe || '').trim())
  })
  const facturaId = String(hints.facturaId || '').trim()
  if (facturaId) {
    const byId = aceptadas.find((item) => String(item.id) === facturaId)
    if (byId?.cufe) return String(byId.cufe).trim()
  }
  const wanted = String(hints.numFactura || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]/g, '')
  if (wanted) {
    const byNumero = aceptadas.find((item) => {
      const full =
        'invoiceNumber' in item && item.invoiceNumber
          ? String(item.invoiceNumber).toUpperCase()
          : numeroCompletoAlanube(item).toUpperCase()
      const numero = 'numero' in item ? String(item.numero) : ''
      return full === wanted || numero === wanted
    })
    if (byNumero?.cufe) return String(byNumero.cufe).trim()
  }
  return String(aceptadas[0]?.cufe || '').trim()
}

export function alinearFacturaAlanubeConPaciente(factura, patient) {
  if (!factura || !patient) return factura
  const localId = String(patient.id ?? patient.syncId ?? '').trim()
  if (!localId) return factura
  return { ...factura, patientId: localId }
}
