import { useEffect, useState, type FormEvent } from 'react'
import { usePermisos } from '@/hooks/usePermisos'
import {
  fetchAlanubeConfig,
  saveAlanubeConfig,
  type AlanubeRegimen,
  type AlanubeTipoPersona,
} from '@/services/alanubeApiService'
import { computeNitDv, extractNitDigits } from '@/utils/nit'

type AlanubeFormState = {
  nit: string
  dv: string
  razon_social: string
  tipo_persona: AlanubeTipoPersona
  regimen_tributario: AlanubeRegimen
  responsabilidad_fiscal: string
  prefijo_fe: string
  resolucion_numero: string
  rango_desde: string | number
  rango_hasta: string | number
  fecha_desde: string
  fecha_hasta: string
  consecutivo_actual: number
  servicios_salud_excluidos_iva: boolean
  email: string
}

const shell = {
  fontFamily: 'Inter, system-ui, sans-serif',
  fontSize: '16px',
  lineHeight: 1.5,
}

const fieldClass =
  'mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-base text-slate-900 outline-none focus:border-dental-400 focus:ring-2 focus:ring-dental-100'

const labelClass = 'block text-sm font-medium text-slate-700'

export function ConfiguracionAlanubeTab() {
  const { puedeConfigurarSedeYEquipo, esTitular } = usePermisos()
  const canEdit = puedeConfigurarSedeYEquipo || esTitular

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [advanced, setAdvanced] = useState(false)
  const [form, setForm] = useState<AlanubeFormState>({
    nit: '',
    dv: '',
    razon_social: '',
    tipo_persona: 'JURIDICA',
    regimen_tributario: 'ORDINARIO',
    responsabilidad_fiscal: 'O-13',
    prefijo_fe: '',
    resolucion_numero: '',
    rango_desde: '',
    rango_hasta: '',
    fecha_desde: '',
    fecha_hasta: '',
    consecutivo_actual: 0,
    servicios_salud_excluidos_iva: true,
    email: '',
  })
  const [companyMeta, setCompanyMeta] = useState<{
    alanube_company_id: string | null
    company_status: string
  }>({
    alanube_company_id: null,
    company_status: 'PENDING',
  })

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoading(true)
      setError(null)
      try {
        const config = await fetchAlanubeConfig()
        if (cancelled || !config) return
        setForm((prev) => ({
          ...prev,
          nit: config.nit || '',
          dv: config.dv || '',
          razon_social: config.razon_social || '',
          tipo_persona: config.tipo_persona || 'JURIDICA',
          regimen_tributario: config.regimen_tributario || 'ORDINARIO',
          responsabilidad_fiscal: config.responsabilidad_fiscal || 'O-13',
          prefijo_fe: config.prefijo_fe || '',
          resolucion_numero: config.resolucion_numero || '',
          rango_desde: config.rango_desde ?? '',
          rango_hasta: config.rango_hasta ?? '',
          fecha_desde: config.fecha_desde ? String(config.fecha_desde).slice(0, 10) : '',
          fecha_hasta: config.fecha_hasta ? String(config.fecha_hasta).slice(0, 10) : '',
          consecutivo_actual: Number(config.consecutivo_actual) || 0,
          servicios_salud_excluidos_iva: config.servicios_salud_excluidos_iva !== false,
        }))
        setCompanyMeta({
          alanube_company_id: config.alanube_company_id || null,
          company_status: config.company_status || 'PENDING',
        })
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'No se pudo cargar Alanube.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const setField = <K extends keyof AlanubeFormState>(key: K, value: AlanubeFormState[K]) => {
    setForm((prev) => {
      const next = { ...prev, [key]: value }
      if (key === 'nit') {
        const digits = extractNitDigits(String(value))
        next.nit = digits
        if (digits.length >= 5) next.dv = String(computeNitDv(digits))
      }
      return next
    })
  }

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!canEdit) return
    setSaving(true)
    setMessage(null)
    setError(null)
    try {
      const result = await saveAlanubeConfig({
        ...form,
        rango_desde: form.rango_desde === '' ? null : Number(form.rango_desde),
        rango_hasta: form.rango_hasta === '' ? null : Number(form.rango_hasta),
        consecutivo_actual: Number(form.consecutivo_actual) || 0,
      })
      setCompanyMeta({
        alanube_company_id: result.config?.alanube_company_id || null,
        company_status: result.config?.company_status || 'PENDING',
      })
      setMessage('Configuración guardada y empresa registrada/actualizada en Alanube.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la configuración.')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="card" style={shell}>
        <p className="text-slate-600">Cargando configuración Alanube…</p>
      </div>
    )
  }

  return (
    <section className="card space-y-4" style={shell}>
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Facturación electrónica DIAN (Alanube)</h2>
        <p className="mt-1 text-base text-slate-600">
          Configure NIT, régimen y resolución DIAN. El recibo de caja interno no se modifica.
        </p>
      </div>

      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
        Empresa Alanube:{' '}
        <strong>{companyMeta.alanube_company_id || 'sin registrar'}</strong>
        {' · '}
        Estado: <strong>{companyMeta.company_status}</strong>
      </div>

      {!canEdit ? (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Solo el titular o administrador de la clínica puede editar esta configuración.
        </p>
      ) : null}

      <form onSubmit={onSubmit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClass}>NIT</label>
            <input
              className={fieldClass}
              value={form.nit}
              disabled={!canEdit}
              onChange={(e) => setField('nit', e.target.value)}
              required
            />
          </div>
          <div>
            <label className={labelClass}>DV</label>
            <input
              className={fieldClass}
              value={form.dv}
              disabled={!canEdit}
              maxLength={1}
              onChange={(e) => setField('dv', e.target.value.replace(/\D/g, '').slice(0, 1))}
              required
            />
          </div>
        </div>

        <div>
          <label className={labelClass}>Razón social</label>
          <input
            className={fieldClass}
            value={form.razon_social}
            disabled={!canEdit}
            onChange={(e) => setField('razon_social', e.target.value)}
            required
            minLength={5}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClass}>Tipo de persona</label>
            <select
              className={fieldClass}
              value={form.tipo_persona}
              disabled={!canEdit}
              onChange={(e) => setField('tipo_persona', e.target.value as AlanubeTipoPersona)}
            >
              <option value="JURIDICA">Jurídica</option>
              <option value="NATURAL">Natural</option>
            </select>
          </div>
          <div>
            <label className={labelClass}>Régimen tributario</label>
            <select
              className={fieldClass}
              value={form.regimen_tributario}
              disabled={!canEdit}
              onChange={(e) => setField('regimen_tributario', e.target.value as AlanubeRegimen)}
            >
              <option value="ORDINARIO">Ordinario</option>
              <option value="RST">RST</option>
              <option value="NO_RESPONSABLE">No responsable</option>
            </select>
          </div>
        </div>

        <div>
          <label className={labelClass}>Responsabilidad fiscal (DIAN)</label>
          <input
            className={fieldClass}
            value={form.responsabilidad_fiscal}
            disabled={!canEdit}
            onChange={(e) => setField('responsabilidad_fiscal', e.target.value)}
            placeholder="Ej. O-13;O-15"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClass}>Prefijo FE</label>
            <input
              className={fieldClass}
              value={form.prefijo_fe}
              disabled={!canEdit}
              onChange={(e) => setField('prefijo_fe', e.target.value.toUpperCase())}
              required
            />
          </div>
          <div>
            <label className={labelClass}>Resolución DIAN</label>
            <input
              className={fieldClass}
              value={form.resolucion_numero}
              disabled={!canEdit}
              onChange={(e) => setField('resolucion_numero', e.target.value)}
              required
            />
          </div>
        </div>

        <button
          type="button"
          className="text-sm font-medium text-dental-700 underline"
          onClick={() => setAdvanced((v) => !v)}
        >
          {advanced ? 'Ocultar rango y vigencia' : 'Mostrar rango, vigencia y consecutivo'}
        </button>

        {advanced ? (
          <div className="grid gap-4 rounded-lg border border-slate-100 bg-slate-50/80 p-3 sm:grid-cols-2">
            <div>
              <label className={labelClass}>Rango desde</label>
              <input
                type="number"
                className={fieldClass}
                value={form.rango_desde}
                disabled={!canEdit}
                onChange={(e) => setField('rango_desde', e.target.value)}
              />
            </div>
            <div>
              <label className={labelClass}>Rango hasta</label>
              <input
                type="number"
                className={fieldClass}
                value={form.rango_hasta}
                disabled={!canEdit}
                onChange={(e) => setField('rango_hasta', e.target.value)}
              />
            </div>
            <div>
              <label className={labelClass}>Fecha desde</label>
              <input
                type="date"
                className={fieldClass}
                value={form.fecha_desde}
                disabled={!canEdit}
                onChange={(e) => setField('fecha_desde', e.target.value)}
              />
            </div>
            <div>
              <label className={labelClass}>Fecha hasta</label>
              <input
                type="date"
                className={fieldClass}
                value={form.fecha_hasta}
                disabled={!canEdit}
                onChange={(e) => setField('fecha_hasta', e.target.value)}
              />
            </div>
            <div>
              <label className={labelClass}>Consecutivo actual</label>
              <input
                type="number"
                className={fieldClass}
                value={form.consecutivo_actual}
                disabled={!canEdit}
                onChange={(e) => setField('consecutivo_actual', e.target.value)}
              />
            </div>
            <div className="flex items-end pb-2">
              <label className="inline-flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={form.servicios_salud_excluidos_iva}
                  disabled={!canEdit}
                  onChange={(e) => setField('servicios_salud_excluidos_iva', e.target.checked)}
                />
                Servicios de salud excluidos de IVA
              </label>
            </div>
          </div>
        ) : null}

        {error ? (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
        ) : null}
        {message ? (
          <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{message}</p>
        ) : null}

        {canEdit ? (
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? 'Guardando…' : 'Guardar y registrar empresa en Alanube'}
          </button>
        ) : null}
      </form>
    </section>
  )
}

export default ConfiguracionAlanubeTab
