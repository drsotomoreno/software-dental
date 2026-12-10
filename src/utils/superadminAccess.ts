import {
  getStoredApiAuth,
  isApiSuperAdmin,
  isFabricatedMasterToken,
  SUPERADMIN_EMAIL,
} from '@/services/apiAuthService'

type Identity = { email?: string | null; rol?: string | null; role?: string | null } | null | undefined

/**
 * God Mode del panel global.
 * La sesión solo es superadministrador si el correo es la cuenta maestra
 * (`doctormauriciosoto@gmail.com`). Un `rol === 'superadmin'` guardado en
 * el navegador, o un admin de clínica, no abre este panel.
 */
export function sessionIsSuperAdmin(user?: Identity): boolean {
  const email = String(user?.email ?? '').trim().toLowerCase()
  if (email) return email === SUPERADMIN_EMAIL
  return isApiSuperAdmin(getStoredApiAuth()?.user)
}

/**
 * Correo de verificación (MAIL_FROM / Resend / Brevo): solo cuenta maestra
 * con rol `superadmin` y token API real (no fabricado, no demo local).
 * Admin de clínica, odontólogo, asistente, colaborador o demo → false.
 */
export function canManagePlatformMailSettings(user?: Identity): boolean {
  const auth = getStoredApiAuth()
  if (!auth?.token || isFabricatedMasterToken(auth.token)) return false
  const apiUser = user ?? auth.user
  if (!sessionIsSuperAdmin(apiUser)) return false
  const rol = String(apiUser?.rol ?? apiUser?.role ?? '')
    .trim()
    .toLowerCase()
  return rol === 'superadmin'
}
