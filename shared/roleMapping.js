/**
 * Mapeo canónico UI/Dexie ↔ roles de producto y Postgres colaboradores.
 * Fail-closed: desconocidos y COLABORADOR_ADMIN NUNCA heredan permisos clínicos
 * de odontólogo.
 *
 * @typedef {'superadmin' | 'admin' | 'odontologo' | 'recepcion'} CanonicalRole
 */

/** @type {ReadonlySet<string>} */
export const CANONICAL_ROLES = new Set(['superadmin', 'admin', 'odontologo', 'recepcion'])

/**
 * @param {string | null | undefined} role
 * @returns {CanonicalRole}
 */
export function normalizeCanonicalRole(role) {
  const value = String(role ?? '')
    .trim()
    .toLowerCase()

  if (value === 'superadmin') return 'superadmin'

  if (
    value === 'admin' ||
    value === 'administrador' ||
    value === 'admin_clinica' ||
    value === 'titular'
  ) {
    return 'admin'
  }

  if (value === 'odontologo' || value === 'colaborador_clinico') {
    return 'odontologo'
  }

  if (
    value === 'recepcion' ||
    value === 'auxiliar' ||
    value === 'assistant' ||
    value === 'colaborador_admin'
  ) {
    return 'recepcion'
  }

  // Desconocido / vacío: sin clínica de odontólogo.
  return 'recepcion'
}

/**
 * ¿El rol canónico implica escritura/firma clínica de odontólogo?
 * @param {string | null | undefined} role
 */
export function roleGrantsClinicalOdontologo(role) {
  const canonical = normalizeCanonicalRole(role)
  return canonical === 'odontologo' || canonical === 'admin' || canonical === 'superadmin'
}
