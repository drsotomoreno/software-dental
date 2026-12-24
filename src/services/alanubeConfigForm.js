export const DEPARTAMENTOS_DANE = [
  ['91', 'Amazonas'],
  ['05', 'Antioquia'],
  ['81', 'Arauca'],
  ['08', 'Atlántico'],
  ['11', 'Bogotá D.C.'],
  ['13', 'Bolívar'],
  ['15', 'Boyacá'],
  ['17', 'Caldas'],
  ['18', 'Caquetá'],
  ['85', 'Casanare'],
  ['19', 'Cauca'],
  ['20', 'Cesar'],
  ['27', 'Chocó'],
  ['23', 'Córdoba'],
  ['25', 'Cundinamarca'],
  ['94', 'Guainía'],
  ['95', 'Guaviare'],
  ['41', 'Huila'],
  ['44', 'La Guajira'],
  ['47', 'Magdalena'],
  ['50', 'Meta'],
  ['52', 'Nariño'],
  ['54', 'Norte de Santander'],
  ['86', 'Putumayo'],
  ['63', 'Quindío'],
  ['66', 'Risaralda'],
  ['88', 'San Andrés y Providencia'],
  ['68', 'Santander'],
  ['70', 'Sucre'],
  ['73', 'Tolima'],
  ['76', 'Valle del Cauca'],
  ['97', 'Vaupés'],
  ['99', 'Vichada'],
]

export function etiquetaEmisorDian(companyId, status) {
  if (!String(companyId || '').trim()) return 'Sin registrar'
  const estado = String(status || '').toUpperCase()
  if (estado === 'ACTIVE') return 'Activo'
  if (estado === 'SUSPENDED') return 'Suspendido'
  return 'Pendiente'
}

export function etiquetaNombreEmisor(tipoPersona) {
  const tipo = String(tipoPersona || '').toUpperCase()
  if (tipo === 'NATURAL') return 'Nombre completo (persona natural)'
  if (tipo === 'JURIDICA') return 'Razón social'
  return 'Nombre o razón social'
}

export function dvObligatorio(tipoPersona) {
  return String(tipoPersona || '').toUpperCase() === 'JURIDICA'
}

export function camposObligatoriosFaltantes(form = {}) {
  const faltan = []
  const tipo = String(form.tipo_persona || '').toUpperCase()
  if (tipo !== 'NATURAL' && tipo !== 'JURIDICA') faltan.push('tipo_persona')
  if (!String(form.nit || '').trim()) faltan.push('nit')
  if (dvObligatorio(form.tipo_persona) && !String(form.dv || '').trim()) faltan.push('dv')
  if (String(form.razon_social || '').trim().length < 5) faltan.push('razon_social')
  if (!String(form.prefijo_fe || '').trim()) faltan.push('prefijo_fe')
  if (!String(form.resolucion_numero || '').trim()) faltan.push('resolucion_numero')
  if (!String(form.direccion_fiscal || '').trim()) faltan.push('direccion_fiscal')
  if (!/^\d{2}$/.test(String(form.departamento_codigo || '').trim())) faltan.push('departamento_codigo')
  const departamento = String(form.departamento_codigo || '').trim()
  const ciudad = String(form.ciudad_codigo || '').trim()
  if (!/^\d{5}$/.test(ciudad) || (/^\d{2}$/.test(departamento) && !ciudad.startsWith(departamento))) {
    faltan.push('ciudad_codigo')
  }
  if (!/^[A-Za-z]{2}$/.test(String(form.pais || '').trim())) faltan.push('pais')
  if (!String(form.email_fiscal || '').includes('@')) faltan.push('email_fiscal')
  if (String(form.telefono || '').replace(/\D/g, '').length < 7) faltan.push('telefono')
  if (!/^\d{3,10}$/.test(String(form.ciiu || '').trim())) faltan.push('ciiu')
  return faltan
}

export function formularioEmisorListo(form = {}) {
  return camposObligatoriosFaltantes(form).length === 0
}
