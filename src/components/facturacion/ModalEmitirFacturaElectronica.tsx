import { useEffect, useMemo, useState } from 'react'
import {
  alanubeEstadoLabel,
  alanubeEstadoPanelClass,
  alanubePackageUrl,
  emitirAlanubeFactura,
  fetchAlanubeAdquiriente,
  hasAlanubeDownloadUrl,
  isAlanubeAcceptedEstado,
  needsAlanubePackageRefresh,
  sincronizarAlanubeFactura,
  type AlanubeFactura,
  type AlanubeInvoiceItem,
} from '@/services/alanubeApiService'

const shell = {
  fontFamily: 'Inter, system-ui, sans-serif',
  fontSize: '16px',
  lineHeight: 1.5,
}

type ModalEmitirFacturaElectronicaProps = {
  open: boolean
  onClose: () => void
  patientId?: string
  patientName?: string
  patientDocumentType?: string
  patientDocumentNumber?: string
  patientEmail?: string
  items?: AlanubeInvoiceItem[]
  historiaClinicaId?: string | null
  reciboCajaId?: string | null
  onEmitted?: (factura: AlanubeFactura) => void
}

/**
 * Modal para emitir FEV vía Alanube sin reemplazar el recibo de caja interno.
 */
export function ModalEmitirFacturaElectronica({
  open,
  onClose,
  patientId,
  patientName = '',
  patientDocumentType = 'CC',
  patientDocumentNumber = '',
  patientEmail = '',
  items = [],
  historiaClinicaId = null,
  reciboCajaId = null,
  onEmitted,
}: ModalEmitirFacturaElectronicaProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [adquirienteName, setAdquirienteName] = useState(patientName || '')
  const [adquirienteEmail, setAdquirienteEmail] = useState(patientEmail || '')
  const [docType, setDocType] = useState(patientDocumentType || 'CC')
  const [docNumber, setDocNumber] = useState(patientDocumentNumber || '')
  const [observaciones, setObservaciones] = useState('')
  const [factura, setFactura] = useState<AlanubeFactura | null>(null)
  const [lookupBusy, setLookupBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    setFactura(null)
    setAdquirienteName(patientName || '')
    setAdquirienteEmail(patientEmail || '')
    setDocType(patientDocumentType || 'CC')
    setDocNumber(patientDocumentNumber || '')
  }, [open, patientName, patientEmail, patientDocumentType, patientDocumentNumber])

  const preview = useMemo(() => {
    let subtotal = 0
    const rows = (items || []).map((item) => {
      const qty = Math.max(0, Number(item.quantity) || 0)
      const price = Number(item.unitPrice ?? item.unitValue ?? 0) || 0
      const line = qty * price
      subtotal += line
      return {
        code: item.code || item.cups || '—',
        description: item.description || 'Servicio odontológico',
        quantity: qty,
        unitPrice: price,
        line,
        iva: 0,
      }
    })
    return { rows, subtotal, totalIva: 0, total: subtotal }
  }, [items])

  if (!open) return null

  const lookupAdquiriente = async () => {
    setLookupBusy(true)
    setError(null)
    try {
      const data = await fetchAlanubeAdquiriente(docType, docNumber)
      if (data?.name) setAdquirienteName(data.name)
      if (data?.email) setAdquirienteEmail(data.email)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo consultar el adquiriente.')
    } finally {
      setLookupBusy(false)
    }
  }

  const emit = async () => {
    if (!patientId) {
      setError('Falta pacienteId.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await emitirAlanubeFactura({
        pacienteId: patientId,
        historiaClinicaId,
        reciboCajaId,
        items: items.map((item) => ({
          code: item.code || item.cups,
          cups: item.cups || item.code,
          description: item.description,
          quantity: Number(item.quantity) || 1,
          unitPrice: Number(item.unitPrice ?? item.unitValue ?? 0) || 0,
        })),
        medioPago: 'contado',
        observaciones,
        customer: {
          tipoDocumento: docType,
          numeroDocumento: docNumber,
          name: adquirienteName,
          email: adquirienteEmail,
        },
      })
      setFactura(result.factura)
      onEmitted?.(result.factura)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo emitir la factura electrónica.')
    } finally {
      setBusy(false)
    }
  }

  const sync = async () => {
    if (!factura?.id) return
    setBusy(true)
    setError(null)
    try {
      const updated = await sincronizarAlanubeFactura(factura.id)
      setFactura(updated)
      onEmitted?.(updated)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo sincronizar.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 p-3 sm:items-center"
      role="dialog"
      aria-modal="true"
      style={shell}
    >
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Emitir Factura Electrónica (DIAN)</h2>
            <p className="mt-1 text-base text-slate-600">
              Emisión Alanube independiente del recibo de caja interno.
            </p>
          </div>
          <button type="button" className="btn-secondary text-sm" onClick={onClose}>
            Cerrar
          </button>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div>
            <label className="text-sm font-medium text-slate-700">Tipo doc.</label>
            <select
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-base"
              value={docType}
              onChange={(e) => setDocType(e.target.value)}
            >
              <option value="CC">CC</option>
              <option value="CE">CE</option>
              <option value="NIT">NIT</option>
              <option value="TI">TI</option>
              <option value="PA">PA</option>
              <option value="RC">RC</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="text-sm font-medium text-slate-700">Número</label>
            <div className="mt-1 flex gap-2">
              <input
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-base"
                value={docNumber}
                onChange={(e) => setDocNumber(e.target.value)}
              />
              <button
                type="button"
                className="btn-secondary whitespace-nowrap text-sm"
                disabled={lookupBusy}
                onClick={lookupAdquiriente}
              >
                {lookupBusy ? '…' : 'Autocompletar'}
              </button>
            </div>
          </div>
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div>
            <label className="text-sm font-medium text-slate-700">Nombre adquiriente</label>
            <input
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-base"
              value={adquirienteName}
              onChange={(e) => setAdquirienteName(e.target.value)}
            />
          </div>
          <div>
            <label className="text-sm font-medium text-slate-700">Correo</label>
            <input
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-base"
              value={adquirienteEmail}
              onChange={(e) => setAdquirienteEmail(e.target.value)}
            />
          </div>
        </div>

        <div className="mt-4">
          <h3 className="text-base font-semibold text-slate-800">Vista previa CUPS (excluidos de IVA)</h3>
          <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200">
            {preview.rows.map((row, index) => (
              <li key={`${row.code}-${index}`} className="flex justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-medium text-slate-800">{row.code}</span>
                  {' · '}
                  {row.description}
                  <span className="block text-slate-500">
                    {row.quantity} × ${row.unitPrice.toLocaleString('es-CO')} · IVA $0
                  </span>
                </span>
                <span className="tabular-nums font-medium text-slate-900">
                  ${row.line.toLocaleString('es-CO')}
                </span>
              </li>
            ))}
            {preview.rows.length === 0 ? (
              <li className="px-3 py-3 text-sm text-slate-500">Sin ítems para facturar.</li>
            ) : null}
          </ul>
          <p className="mt-2 text-right text-base font-semibold text-slate-900">
            Total ${preview.total.toLocaleString('es-CO')}
          </p>
        </div>

        <details className="mt-3">
          <summary className="cursor-pointer text-sm font-medium text-dental-700">
            Observaciones (opcional)
          </summary>
          <textarea
            className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2 text-base"
            rows={3}
            value={observaciones}
            onChange={(e) => setObservaciones(e.target.value)}
          />
        </details>

        {factura ? (
          <div className={`mt-4 rounded-lg border px-3 py-3 text-sm ${alanubeEstadoPanelClass(factura.estado)}`}>
            <p className="font-semibold">
              {alanubeEstadoLabel(factura.estado, factura.cufe)}
            </p>
            {String(factura.estado || '').toUpperCase() === 'ACCEPTED_WITH_OBSERVATIONS' ? (
              <p className="mt-1 text-sm opacity-90">
                La DIAN aceptó el documento con observaciones informativas. El CUFE es válido; no es un rechazo.
              </p>
            ) : null}
            <p className="mt-1">
              {factura.prefijo}
              {factura.numero}
              {factura.cufe ? ` · CUFE ${factura.cufe}` : ''}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {hasAlanubeDownloadUrl(alanubePackageUrl(factura)) ? (
                <a
                  className="btn-secondary text-xs"
                  href={alanubePackageUrl(factura)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {hasAlanubeDownloadUrl(factura.zip_url) ? 'Descargar paquete (ZIP)' : 'Descargar PDF'}
                </a>
              ) : (
                <span
                  className="inline-flex cursor-not-allowed items-center rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-400"
                  title="El ZIP con PDF aún no está disponible o expiró; sincronice para refrescar el enlace"
                  aria-disabled="true"
                >
                  PDF no disponible
                </span>
              )}
              {hasAlanubeDownloadUrl(factura.xml_url) ? (
                <a className="btn-secondary text-xs" href={String(factura.xml_url)} target="_blank" rel="noreferrer">
                  Descargar XML
                </a>
              ) : null}
              {hasAlanubeDownloadUrl(factura.attached_document_url) ? (
                <a
                  className="btn-secondary text-xs"
                  href={String(factura.attached_document_url)}
                  target="_blank"
                  rel="noreferrer"
                >
                  AttachedDocument
                </a>
              ) : null}
              <button type="button" className="btn-secondary text-xs" disabled={busy} onClick={sync}>
                {needsAlanubePackageRefresh(factura) ? 'Sincronizar / actualizar paquete' : 'Sincronizar estado'}
              </button>
            </div>
            {needsAlanubePackageRefresh(factura) ? (
              <p className="mt-2 text-xs opacity-80">
                El enlace del paquete ZIP (incluye el PDF) dura 60 minutos o aún no llegó. Sincronice para
                consultar de nuevo GET /invoices y obtener un enlace vigente.
              </p>
            ) : null}
            {isAlanubeAcceptedEstado(factura.estado) && factura.cufe ? (
              <p className="mt-2 break-all font-mono text-xs opacity-80">CUFE completo: {factura.cufe}</p>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
        ) : null}

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cerrar
          </button>
          {!factura ? (
            <button
              type="button"
              className="btn-primary"
              disabled={busy || preview.rows.length === 0}
              onClick={emit}
            >
              {busy ? 'Emitiendo…' : 'Emitir Factura Electrónica (DIAN)'}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export default ModalEmitirFacturaElectronica
