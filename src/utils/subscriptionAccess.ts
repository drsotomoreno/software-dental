import type { ApiSubscriptionUser } from '@/services/apiAuthService'
import {
  clinicalAccessTier,
  type ClinicalAccessTier,
} from '../../shared/clinicalAccess.js'

export function accessTier(user?: ApiSubscriptionUser | null): ClinicalAccessTier {
  return clinicalAccessTier(user)
}

export function isSubscriptionCurrent(user?: ApiSubscriptionUser | null): boolean {
  return accessTier(user) !== 'none'
}

export function userNeedsWelcome(user?: ApiSubscriptionUser | null): boolean {
  if (!user) return false
  return accessTier(user) === 'none'
}

/** Destino post-login/registro: sin plan solo demo; con prueba o plan el consultorio. */
export function postAuthDestination(user?: ApiSubscriptionUser | null, fallback = '/app'): string {
  if (userNeedsWelcome(user)) return '/demo'
  return fallback
}

export function userHasTrialLimits(user?: ApiSubscriptionUser | null): boolean {
  return accessTier(user) === 'trial'
}

/**
 * Rutas que una sesión válida sin plan/prueba (tier none) puede abrir sin
 * rebotar a /demo. Incluye onboarding, planes/checkout y perfil de cuenta.
 * /demo y /planes|/subscription-plans viven fuera de ProtectedRoute; se listan
 * aquí para un solo criterio de “salida de pago”.
 */
export const UNPAID_SESSION_ALLOWED_PATHS = [
  '/demo',
  '/welcome-trial',
  '/suscripcion',
  '/perfil',
  '/planes',
  '/subscription-plans',
  '/activar',
] as const

export function normalizeAppPath(pathname: string): string {
  return String(pathname || '/').replace(/\/+$/, '') || '/'
}

/** true si el path (sin query) es onboarding/planes/checkout para cuentas sin suscripción. */
export function isUnpaidSessionAllowedPath(pathname: string): boolean {
  const path = normalizeAppPath(pathname)
  return UNPAID_SESSION_ALLOWED_PATHS.some(
    (allowed) => path === allowed || path.startsWith(`${allowed}/`),
  )
}
