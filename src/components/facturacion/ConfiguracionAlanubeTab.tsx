import { useEffect, useState, type FormEvent } from 'react'
import { usePermisos } from '@/hooks/usePermisos'
import {
  fetchAlanubeConfig,
  saveAlanubeConfig,
  type AlanubeClinicOption,
  type AlanubeRegimen,
  type AlanubeTipoPersona,
} from '@/services/alanubeApiService'
import {
  DEPARTAMENTOS_DANE,
  dvObligatorio,
  etiquetaEmisorDian,
  etiquetaNombreEmisor,
  formularioEmisorListo,
} from '@/services/alanubeConfigForm.js'
import { computeNitDv, extractNitDigits } from '@/utils/nit'

type AlanubeFormState = {
  nit: string
  dv: string
  razon_social: string
  tipo_persona: AlanubeTipoPersona | ''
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
  direccion_fiscal: string
  departamento_codigo: string
  ciudad_codigo: string
  pais: string
  email_fiscal: string
  telefono: string
  ciiu: string
  technical_key: string
}

const shell = {
  fontFamily: 'Inter, system-ui, sans-serif',
  fontSize: '16px',
  lineHeight: 1.5,
}

const fieldClass =
  'mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-base text-slate-900 outline-none focus:border-dental-400 focus:ring-2 focus:ring-dental-100'

const labelClass = 'block text-sm font-medium text-slate-700'

const emptyForm = (): AlanubeFormState => ({
  nit: '',
  dv: '',
  razon_social: '',
  tipo_persona: '',
  regimen_tributario: 'ORDINARIO',
  responsabilidad_fiscal: '',
  prefijo_fe: '',
  resolucion_numero: '',
  rango_desde: '',
  rango_hasta: '',
  fecha_desde: '',
  fecha_hasta: '',
  consecutivo_actual: 0,
  servicios_salud_excluidos_iva: true,
  direccion_fiscal: '',
  departamento_codigo: '',
  ciudad_codigo: '',
  pais: '',
  email_fiscal: '',
  telefono: '',
  ciiu: '',
  technical_key: '',
})

export function ConfiguracionAlanubeTab() {
  const { puedeConfigurarSedeYEquipo, esTitular } = usePermisos()
  const canEdit = puedeConfigurarSedeYEquipo || esTitular

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [advanced, setAdvanced] = useState(false)
  const [clinicaId, setClinicaId] = useState('')
  const [clinicas, setClinicas] = useState<AlanubeClinicOption[]>([])
  const [requiereSelector, setRequiereSelector] = useState(false)
  const [form, setForm] = useState<AlanubeFormState>(emptyForm)
  const [companyMeta, setCompanyMeta] = useState<{
    alanube_company_id: string | null
    company_status: string
    technical_key_configurada: boolean
  }>({
    alanube_company_id: null,
    company_status: 'PENDING',
    technical_key_configurada: false,
  })
  const [ambienteOperacion, setAmbienteOperacion] = useState('sandbox')

  const applyConfig = (config: Awaited<ReturnType<typeof fetchAlanubeConfig>>['config']) => {
    if (!config) {
      setForm(emptyForm())
      setCompanyMeta({
        alanube_company_id: null,
        company_status: 'PENDING',
        technical_key_configurada: false,
      })
      return
    }
    setForm({
      nit: config.nit || '',
      dv: config.dv || '',
      razon_social: config.razon_social || '',
      tipo_persona: config.tipo_persona === 'NATURAL' || config.tipo_persona === 'JURIDICA' ? config.tipo_persona : '',
      regimen_tributario: config.regimen_tributario || 'ORDINARIO',
      responsabilidad_fiscal: config.responsabilidad_fiscal || '',
      prefijo_fe: config.prefijo_fe || '',
      resolucion_numero: config.resolucion_numero || '',
      rango_desde: config.rango_desde ?? '',
      rango_hasta: config.rango_hasta ?? '',
      fecha_desde: config.fecha_desde ? String(config.fecha_desde).slice(0, 10) : '',
      fecha_hasta: config.fecha_hasta ? String(config.fecha_hasta).slice(0, 10) : '',
      consecutivo_actual: Number(config.consecutivo_actual) || 0,
      servicios_salud_excluidos_iva: config.servicios_salud_excluidos_iva !== false,
      direccion_fiscal: config.direccion_fiscal || '',
      departamento_codigo: config.departamento_codigo || '',
      ciudad_codigo: config.ciudad_codigo || '',
      pais: config.pais || '',
      email_fiscal: config.email_fiscal || '',
      telefono: config.telefono || '',
      ciiu: config.ciiu || '',
      technical_key: '',
    })
    setCompanyMeta({
      alanube_company_id: config.alanube_company_id || null,
      company_status: config.company_status || 'PENDING',
      technical_key_configurada: config.technical_key_configurada === true,
    })
  }

  const loadConfig = async (selectedClinicId?: string) => {
    setLoading(true)
    setError(null)
    try {
      const payload = await fetchAlanubeConfig(selectedClinicId)
      setClinicaId(payload.clinica_id || selectedClinicId || '')
      setClinicas(payload.clinicas || [])
      setRequiereSelector(payload.requiere_selector === true)
      setAmbienteOperacion(payload.ambiente_operacion || 'sandbox')
      applyConfig(payload.config)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la configuración del emisor.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadConfig()
  }, [])

  const setField = <K extends keyof AlanubeFormState>(key: K, value: AlanubeFormState[K]) => {
    setForm((prev) => {
      const next = { ...prev, [key]: value }
      if (key === 'nit') {
        const digits = extractNitDigits(String(value))
        next.nit = digits
        if (digits.length >= 5 && dvObligatorio(next.tipo_persona)) {
          next.dv = String(computeNitDv(digits))
        }
      }
      if (key === 'tipo_persona' && !dvObligatorio(String(value)) && next.nit.length >= 5 && !next.dv) {
        next.dv = ''
      }
      return next
    })
  }

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!canEdit || saving || !formularioEmisorListo(form)) return
    setSaving(true)
    setMessage(null)
    setError(null)
    try {
      const result = await saveAlanubeConfig({
        ...form,
        clinicaId: clinicaId || undefined,
        rango_desde: form.rango_desde === '' ? null : Number(form.rango_desde),
        rango_hasta: form.rango_hasta === '' ? null : Number(form.rango_hasta),
        consecutivo_actual: Number(form.consecutivo_actual) || 0,
        technical_key: form.technical_key.trim() || undefined,
      })
      setCompanyMeta({
        alanube_company_id: result.config?.alanube_company_id || null,
        company_status: result.config?.company_status || 'PENDING',
        technical_key_configurada: result.config?.technical_key_configurada === true,
      })
      setForm((prev) => ({ ...prev, technical_key: '' }))
      if (result.clinica_id) setClinicaId(result.clinica_id)
      setMessage('Configuración guardada y emisor electrónico DIAN registrado.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la configuración.')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="card" style={shell}>
        <p className="text-slate-600">Cargando configuración del emisor electrónico DIAN…</p>
      </div>
    )
  }

  const produccion = ambienteOperacion === 'production'
  const resolucionSandbox =
    form.prefijo_fe.trim().toUpperCase() === 'SETP' || form.resolucion_numero.trim() === '18760000001'
  const claveLista = !produccion || Boolean(form.technical_key.trim()) || companyMeta.technical_key_configurada
  const puedeGuardar =
    canEdit &&
    !saving &&
    formularioEmisorListo(form) &&
    Boolean(clinicaId) &&
    claveLista &&
    !(produccion && resolucionSandbox)
  const pideDv = dvObligatorio(form.tipo_persona)

  return (
    <section className="card space-y-4" style={shell}>
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Facturación electrónica DIAN</h2>
        <p className="mt-1 text-base text-slate-600">
          Configure identificación, régimen y resolución DIAN. El recibo de caja interno no se modifica.
        </p>
      </div>

      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
        Emisor electrónico DIAN:{' '}
        <strong>{etiquetaEmisorDian(companyMeta.alanube_company_id, companyMeta.company_status)}</strong>
        <span className="mt-1 block text-slate-600">
          Ambiente del servidor: {produccion ? 'producción' : 'sandbox'}. Las facturas SETP de prueba se conservan y no
          se usan para la FEV real cuando el ambiente es producción.
        </span>
      </div>

      {requiereSelector && clinicas.length > 1 ? (
        <div>
          <label className={labelClass}>Clínica activa</label>
          <select
            className={fieldClass}
            value={clinicaId}
            disabled={!canEdit}
            onChange={(e) => {
              const next = e.target.value
              setClinicaId(next)
              void loadConfig(next)
            }}
          >
            {clinicas.map((clinica) => (
              <option key={clinica.id} value={clinica.id}>
                {clinica.nombre}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {!canEdit ? (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Solo el titular o administrador de la clínica puede editar esta configuración.
        </p>
      ) : null}

      <form onSubmit={onSubmit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClass}>Tipo de persona</label>
            <select
              className={fieldClass}
              value={form.tipo_persona}
              disabled={!canEdit}
              onChange={(e) => setField('tipo_persona', e.target.value as AlanubeTipoPersona | '')}
            >
              <option value="">Seleccione tipo de persona</option>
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

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClass}>{form.tipo_persona === 'NATURAL' ? 'Cédula / NIT' : 'NIT'}</label>
            <input
              className={fieldClass}
              value={form.nit}
              disabled={!canEdit}
              onChange={(e) => setField('nit', e.target.value)}
              required
            />
          </div>
          <div>
            <label className={labelClass}>{pideDv ? 'DV' : 'DV (opcional)'}</label>
            <input
              className={fieldClass}
              value={form.dv}
              disabled={!canEdit}
              maxLength={1}
              onChange={(e) => setField('dv', e.target.value.replace(/\D/g, '').slice(0, 1))}
              required={pideDv}
            />
          </div>
        </div>

        <div>
          <label className={labelClass}>{etiquetaNombreEmisor(form.tipo_persona)}</label>
          <input
            className={fieldClass}
            value={form.razon_social}
            disabled={!canEdit}
            onChange={(e) => setField('razon_social', e.target.value)}
            required
            minLength={5}
          />
          {form.tipo_persona === 'NATURAL' ? (
            <p className="mt-1 text-sm text-slate-600">
              Persona natural: nombre completo como en el RUT. La cédula puede ir sin DV; si informa el DV, el emisor se
              registra con NIT.
            </p>
          ) : null}
        </div>

        <div>
          <label className={labelClass}>Responsabilidad fiscal (DIAN)</label>
          <input
            className={fieldClass}
            value={form.responsabilidad_fiscal}
            disabled={!canEdit}
            onChange={(e) => setField('responsabilidad_fiscal', e.target.value)}
            placeholder="Ej. R-99-PN o según RUT"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClass}>Dirección fiscal</label>
            <input
              className={fieldClass}
              value={form.direccion_fiscal}
              disabled={!canEdit}
              onChange={(e) => setField('direccion_fiscal', e.target.value)}
              required
            />
          </div>
          <div>
            <label className={labelClass}>País</label>
            <input
              className={fieldClass}
              value={form.pais}
              disabled={!canEdit}
              maxLength={2}
              onChange={(e) => setField('pais', e.target.value.toUpperCase().slice(0, 2))}
              placeholder="Ej. CO"
              required
            />
          </div>
          <div>
            <label className={labelClass}>Departamento</label>
            <select
              className={fieldClass}
              value={form.departamento_codigo}
              disabled={!canEdit}
              onChange={(e) => setField('departamento_codigo', e.target.value)}
              required
            >
              <option value="">Seleccione departamento</option>
              {DEPARTAMENTOS_DANE.map(([codigo, nombre]) => (
                <option key={codigo} value={codigo}>
                  {codigo} · {nombre}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass}>Ciudad / municipio (código DANE)</label>
            <input
              className={fieldClass}
              value={form.ciudad_codigo}
              disabled={!canEdit}
              inputMode="numeric"
              maxLength={5}
              onChange={(e) => setField('ciudad_codigo', e.target.value.replace(/\D/g, '').slice(0, 5))}
              placeholder="Código DANE de 5 dígitos"
              required
            />
          </div>
          <div>
            <label className={labelClass}>Correo electrónico fiscal</label>
            <input
              type="email"
              className={fieldClass}
              value={form.email_fiscal}
              disabled={!canEdit}
              onChange={(e) => setField('email_fiscal', e.target.value)}
              required
            />
          </div>
          <div>
            <label className={labelClass}>Teléfono</label>
            <input
              className={fieldClass}
              value={form.telefono}
              disabled={!canEdit}
              onChange={(e) => setField('telefono', e.target.value)}
              required
            />
          </div>
          <div>
            <label className={labelClass}>Actividad económica (CIIU)</label>
            <input
              className={fieldClass}
              value={form.ciiu}
              disabled={!canEdit}
              onChange={(e) => setField('ciiu', e.target.value.replace(/\D/g, '').slice(0, 10))}
              placeholder="Código CIIU según RUT"
              required
            />
          </div>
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
                onChange={(e) => setField('consecutivo_actual', Number(e.target.value) || 0)}
              />
            </div>
            <div>
              <label className={labelClass}>Clave técnica de la resolución</label>
              <input
                type="password"
                autoComplete="off"
                className={fieldClass}
                value={form.technical_key}
                disabled={!canEdit}
                onChange={(e) => setField('technical_key', e.target.value)}
                placeholder={
                  companyMeta.technical_key_configurada
                    ? 'Clave técnica ya guardada'
                    : 'Obligatoria para producción'
                }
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
          <button type="submit" className="btn-primary" disabled={!puedeGuardar}>
            {saving ? 'Guardando…' : 'Guardar y registrar emisor electrónico DIAN'}
          </button>
        ) : null}
      </form>
    </section>
  )
}

export default ConfiguracionAlanubeTab
