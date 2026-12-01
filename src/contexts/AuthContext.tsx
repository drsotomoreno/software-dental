import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import {
  getStoredSessionToken,
  logoutSession,
  refreshSession,
  seedUserCredentials,
} from '@/services/authService'
import {
  clearStoredApiAuth,
  canWithEffectiveRole,
  getEffectiveRole,
  getStoredApiAuth,
  isApiSuperAdmin,
  grantMasterLocalSession,
  isMasterCredentials,
  mapApiUserToAuthUser,
  restoreMasterApiSession,
  setStoredApiAuth,
  SUPERADMIN_EMAIL,
  validateApiSession,
  type ApiSubscriptionUser,
} from '@/services/apiAuthService'
import { logAuditEvent } from '@/services/auditService'
import { pullCompleteClinicOnLogin } from '@/services/clinicalSyncService'
import type { AuthUser } from '@/types/auth'
import type { Permission } from '@/utils/permissions'
import { canManageClinicTeam, normalizeRole } from '@/utils/permissions'
import type { UserRole } from '@/types/user'
import { accessTier, userHasTrialLimits, userNeedsWelcome } from '@/utils/subscriptionAccess'
import { clearExpressRegisterFlag } from '@/utils/expressRegister'
import { useClinicalPullSync } from '@/hooks/useClinicalPullSync'
import { recoverMissingProfessionalDocument } from '@/services/professionalDocumentMemory'

interface AuthContextValue {
  user: AuthUser | null
  isLoading: boolean
  needsWelcome: boolean
  isTrialLimited: boolean
  login: (
    identifier: string,
    password: string,
  ) => Promise<{ ok: true; requiresSubscription?: boolean } | { ok: false; error: string }>
  adoptApiSession: (
    token: string,
    incoming: ApiSubscriptionUser,
    password: string,
  ) => Promise<{ ok: true; requiresSubscription?: boolean } | { ok: false; error: string }>
  /** Cierra sesión: sync best-effort (≤2s) y siempre limpia token/estado. */
  logout: () => Promise<{ ok: true } | { ok: false; error: string }>
  refreshSessionUser: () => Promise<void>
  applySessionUser: (apiUser: ApiSubscriptionUser) => void
  can: (permission: Permission) => boolean
  hasRole: (role: UserRole) => boolean
}

const AuthContext = createContext<AuthContextValue | null>(null)

async function sessionUserFromApi(apiUser: ApiSubscriptionUser, token: string) {
  return recoverMissingProfessionalDocument(mapApiUserToAuthUser(apiUser, token))
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  useClinicalPullSync(Boolean(user) && !isLoading && accessTier(getStoredApiAuth()?.user) !== 'none')

  const loadSession = useCallback(async () => {
    try {
      let apiAuth = getStoredApiAuth()

      // Nunca fabricar una sesión Superadmin solo porque localStorage diga
      // doctorSEO_rol=superadmin. Eso filtraba privilegios tras un registro.

      if (apiAuth) {
        // Si el JSON local dice superadmin pero el correo no es el maestro, limpiar.
        if (apiAuth.user?.rol === 'superadmin' && !isApiSuperAdmin(apiAuth.user)) {
          clearStoredApiAuth()
          apiAuth = null
        }
      }

      if (apiAuth) {
        let validation = await validateApiSession(apiAuth.token)
        // Restaurar maestro solo si el correo almacenado YA es la cuenta maestra.
        if (!validation.ok && isApiSuperAdmin(apiAuth.user)) {
          const restored = await restoreMasterApiSession(apiAuth.user.email)
          if (restored && isApiSuperAdmin(restored.user)) {
            validation = {
              ok: true as const,
              user: restored.user,
              expiresAt: null as unknown as string,
              rol: 'superadmin' as const,
            }
            apiAuth = restored
          }
        }
        if (validation.ok) {
          // Rechazar respuesta de servidor que eleve a maestro sin serlo el cliente esperado.
          if (
            isApiSuperAdmin(validation.user) &&
            !isApiSuperAdmin(apiAuth.user) &&
            String(apiAuth.user?.email || '').toLowerCase() !== SUPERADMIN_EMAIL
          ) {
            clearStoredApiAuth()
            setUser(null)
            return
          }
          setStoredApiAuth(apiAuth.token, validation.user)
          // Liberar UI antes del pull: OAuth (?googleDrive=connected) no debe
          // quedar atrapado en "Verificando sesión..." si el sync tarda.
          const authUser = await sessionUserFromApi(validation.user, apiAuth.token)
          try {
            const { resolveClinicSyncId } = await import('../../shared/clinicalSyncScope.js')
            const { ensureDentalDatabaseForAuth } = await import('@/db/database')
            const { unifyLegacyDexieDatabases } = await import('@/db/unifyLegacyDexieDatabases')
            const clinicSyncId = resolveClinicSyncId(validation.user)
            await ensureDentalDatabaseForAuth(validation.user.id, clinicSyncId)
            await unifyLegacyDexieDatabases({
              user: validation.user,
              userId: validation.user.id,
              clinicaId: clinicSyncId,
            })
          } catch (error) {
            console.warn('[auth] Unificación IndexedDB en restore diferida:', error)
          }
          setUser(authUser)
          setIsLoading(false)
          if (accessTier(validation.user) !== 'none') {
            // Marcar hidratación antes del await interno para que los listados
            // no flashéen "sin pacientes" con Dexie vacío tras un deploy.
            void import('@/services/clinicalSyncHealth')
              .then(({ markInitialClinicPullStarted }) => {
                markInitialClinicPullStarted()
              })
              .catch(() => undefined)
            // No await: un pull lento no debe re-bloquear /perfil tras OAuth Drive.
            void pullCompleteClinicOnLogin().catch((error) => {
              console.error('[auth] Pull clínico tras sesión:', error)
            })
          }
          return
        }
        if (validation.requiresPayment && validation.user) {
          setStoredApiAuth(apiAuth.token, validation.user)
          setUser(await sessionUserFromApi(validation.user, apiAuth.token))
          return
        }
        clearStoredApiAuth()
      }

      setUser(null)
    } catch (error) {
      console.error('[auth] Error verificando sesión:', error)
      setUser(null)
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    loadSession()

    const handleApiAuthReady = () => {
      loadSession()
    }

    window.addEventListener('doctorseolabs-auth-ready', handleApiAuthReady)
    return () => window.removeEventListener('doctorseolabs-auth-ready', handleApiAuthReady)
  }, [loadSession])

  const bootstrapApiSession = useCallback(
    async (token: string, incoming: ApiSubscriptionUser, passwordValue: string) => {
      const colaborador = incoming as ApiSubscriptionUser & {
        titular_id?: string | null
        rethus?: string | null
        nombre?: string
        clinicEmail?: string | null
        clinicSyncId?: string | null
      }
      let sessionUser = colaborador
      if (colaborador.titular_id) {
        const clinicEmail = String(colaborador.clinicEmail || '').trim().toLowerCase()
        const titularSync = String(colaborador.clinicSyncId || '').trim()
        const clave = titularSync.startsWith('clinic:')
          ? titularSync.slice('clinic:'.length)
          : titularSync || clinicEmail
        sessionUser = {
          ...colaborador,
          rol: colaborador.rol,
          nombre: colaborador.nombre,
          rethus: colaborador.rethus ?? null,
          rethusNumber: colaborador.rethus || colaborador.rethusNumber,
          clinicEmail: clinicEmail || undefined,
          clinicSyncId: titularSync || (clave ? `clinic:${clave}` : undefined),
          clinicId: clave || colaborador.clinicId,
        }
      }
      setStoredApiAuth(token, sessionUser)
      const { resolveClinicSyncId } = await import('../../shared/clinicalSyncScope.js')
      const { getCurrentClinicId } = await import('@/services/clinicalSyncState')
      const {
        ensureDentalDatabaseForAuth,
        retireOrphanUuidDentalEmrDatabase,
      } = await import('@/db/database')
      const { unifyLegacyDexieDatabases } = await import('@/db/unifyLegacyDexieDatabases')
      const { unlockLocalEncryption } = await import('@/db/localEncryptionKey')
      // Cubo canónico (clinic:email del maestro / clinicId del titular). Nunca UUID crudo.
      const clinicSyncId = resolveClinicSyncId(sessionUser) || getCurrentClinicId()
      await unlockLocalEncryption({
        secret: token,
        userId: String(sessionUser.id),
        clinicId: clinicSyncId,
      })
      await ensureDentalDatabaseForAuth(sessionUser.id, clinicSyncId)
      await retireOrphanUuidDentalEmrDatabase(sessionUser.id, clinicSyncId)
      try {
        await unifyLegacyDexieDatabases({
          user: sessionUser,
          userId: sessionUser.id,
          clinicaId: clinicSyncId,
        })
      } catch (error) {
        console.warn('[auth] Unificación IndexedDB legacy diferida:', error)
      }
      if (accessTier(sessionUser) !== 'none') {
        void import('@/services/clinicalSyncHealth')
          .then(({ markInitialClinicPullStarted }) => {
            markInitialClinicPullStarted()
          })
          .catch(() => undefined)
        // Offline-first: no bloquear login ni la ficha clínica esperando sync.
        void pullCompleteClinicOnLogin().catch((error) => {
          console.error('[auth] Pull clínico tras login:', error)
        })
      }
      const authUser = await sessionUserFromApi(sessionUser, token)
      try {
        await seedUserCredentials(authUser.id, passwordValue)
      } catch (error) {
        console.error('[auth] No se pudo guardar la clave para firmar en este equipo:', error)
      }
      setUser(authUser)
      window.dispatchEvent(new CustomEvent('doctorseolabs-auth-ready'))
      await logAuditEvent({
        action: 'LOGIN_SUCCESS',
        resourceType: 'session',
        resourceId: token,
        user: authUser,
      })
      return { ok: true as const, requiresSubscription: userNeedsWelcome(sessionUser) }
    },
    [],
  )

  const adoptApiSession = useCallback(
    async (token: string, incoming: ApiSubscriptionUser, password: string) => {
      if (!token || !incoming?.id) {
        return { ok: false as const, error: 'La sesión de la cuenta nueva no llegó completa.' }
      }
      if (isApiSuperAdmin(incoming) || incoming.rol === 'superadmin') {
        return { ok: false as const, error: 'Respuesta de sesión inválida. Intente de nuevo.' }
      }
      return bootstrapApiSession(token, incoming, password.trim())
    },
    [bootstrapApiSession],
  )

  const login = useCallback(async (identifier: string, password: string) => {
    const raw = identifier.trim()
    // Correo si contiene @ (sin exigir formato estricto); si no, se trata como cédula.
    const isEmail = raw.includes('@')
    const normalizedEmail = isEmail ? raw.toLowerCase() : ''
    const documentNumber = isEmail ? '' : raw.replace(/\D/g, '')
    const passwordValue = password.trim()
    const masterLogin = isMasterCredentials(normalizedEmail, passwordValue)

    if (!passwordValue || (!normalizedEmail && documentNumber.length < 6)) {
      return {
        ok: false as const,
        error: 'Indique su correo electrónico o número de cédula, y su contraseña.',
      }
    }

    const completeApiLogin = (token: string, incoming: ApiSubscriptionUser) =>
      bootstrapApiSession(token, incoming, passwordValue)

    try {
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(
          isEmail
            ? { identifier: normalizedEmail, email: normalizedEmail, password: passwordValue }
            : { identifier: documentNumber, documentNumber, password: passwordValue },
        ),
      })
      const payload = await response.json().catch(() => ({}))

      if (masterLogin) {
        if (!response.ok || !payload.token || !payload.user) {
          return { ok: false as const, error: 'No se pudo autenticar al superadministrador.' }
        }
        // Solo aceptar sesión maestra si el servidor confirma el correo maestro.
        if (!isApiSuperAdmin(payload.user)) {
          return { ok: false as const, error: 'Credenciales de superadministrador rechazadas.' }
        }
        const granted = grantMasterLocalSession(payload.token)
        const sessionUser = {
          ...payload.user,
          rol: 'superadmin' as const,
          estado_pago: 'exento' as const,
          email: SUPERADMIN_EMAIL,
        }
        return completeApiLogin(granted.token, sessionUser)
      }

      if (
        response.ok &&
        payload.token &&
        payload.user &&
        (payload.success === true || payload.ok === true || payload.success === undefined)
      ) {
        // Un login de clínica nunca puede devolver/activar God Mode.
        if (isApiSuperAdmin(payload.user) || payload.user.rol === 'superadmin') {
          return { ok: false as const, error: 'Respuesta de sesión inválida. Intente de nuevo.' }
        }
        return completeApiLogin(payload.token, payload.user)
      }

      if (response.status === 402 && payload.user && payload.token) {
        if (isApiSuperAdmin(payload.user) || payload.user.rol === 'superadmin') {
          return { ok: false as const, error: 'Respuesta de sesión inválida. Intente de nuevo.' }
        }
        return completeApiLogin(payload.token, payload.user)
      }

      if (response.status === 402 && payload.user) {
        return {
          ok: false as const,
          error: 'Su cuenta no tiene un plan activo. Inicie sesión de nuevo para elegir un plan o la prueba de 7 días.',
        }
      }

      const apiError = String(payload.error ?? '').trim()
      if (apiError || !response.ok) {
        await logAuditEvent({
          action: 'LOGIN_FAILED',
          resourceType: 'session',
          details: `Intento fallido: ${isEmail ? normalizedEmail : documentNumber}`,
          success: false,
          user: null,
        })
        return {
          ok: false as const,
          error: apiError || 'Correo/cédula o contraseña incorrectos.',
        }
      }
    } catch {
      // Sin bypass local de God Mode si el API no responde.
      return { ok: false as const, error: 'No se pudo conectar con el servidor.' }
    }

    return {
      ok: false as const,
      error: masterLogin
        ? 'No se pudo autenticar al superadministrador.'
        : 'No se pudo verificar la suscripción. Sin un plan pagado solo está disponible la prueba gratuita.',
    }
  }, [bootstrapApiSession])

  const refreshSessionUser = useCallback(async () => {
    await loadSession()
  }, [loadSession])

  const applySessionUser = useCallback((apiUser: ApiSubscriptionUser) => {
    const stored = getStoredApiAuth()
    const token = stored?.token || `session-${apiUser.id}`
    setStoredApiAuth(token, apiUser)
    setUser(mapApiUserToAuthUser(apiUser, token))
  }, [])

  const logout = useCallback(async (): Promise<{ ok: true } | { ok: false; error: string }> => {
    const sessionId = user?.sessionId ?? (await getStoredSessionToken())
    const apiToken =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem('doctorSEO_token') || localStorage.getItem('doctorseolabs_api_token')
        : null

    try {
      // Sync agenda + clínico best-effort: tope 10s; emergency si falla; no bloquea el cierre.
      const { guardClinicalLogout, LOGOUT_AGENDA_SYNC_TIMEOUT_MS } = await import(
        '@/services/clinicalLogoutGuard'
      )
      await Promise.race([
        guardClinicalLogout().catch((error) => {
          console.error('[auth] sync previo al logout falló:', error)
        }),
        new Promise<void>((resolve) =>
          window.setTimeout(resolve, LOGOUT_AGENDA_SYNC_TIMEOUT_MS + 500),
        ),
      ])

      if (user) {
        await logAuditEvent({
          action: 'LOGOUT',
          resourceType: 'session',
          resourceId: user.sessionId,
          user,
        }).catch((error) => {
          console.error('[auth] auditoría de logout falló:', error)
        })
      }
    } catch (error) {
      console.error('[auth] logout pre-clean falló (se continúa el cierre):', error)
    }

    // Endpoint de logout del backend (si existe): no bloquear la salida.
    try {
      await Promise.race([
        fetch('/api/logout', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            ...(apiToken ? { Authorization: `Bearer ${apiToken}` } : {}),
          },
        }).catch(() => undefined),
        new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
      ])
    } catch {
      /* sin red / endpoint ausente */
    }

    try {
      const { lockLocalEncryption } = await import('@/db/localEncryptionKey')
      lockLocalEncryption()
    } catch (error) {
      console.error('[auth] No se pudo cerrar el vault de cifrado local:', error)
    }

    void logoutSession(sessionId).catch((error) => {
      console.error('[auth] logoutSession falló:', error)
    })

    clearExpressRegisterFlag()
    clearStoredApiAuth()
    setUser(null)

    // PC de recepción: vaciar Dexie/IndexedDB + storage para no mezclar clínicas/usuarios.
    try {
      const { purgeClientStateOnLogout } = await import('@/bootstrap/clientRecovery')
      await Promise.race([
        purgeClientStateOnLogout(),
        new Promise<void>((resolve) => window.setTimeout(resolve, 3000)),
      ])
    } catch (error) {
      console.error('[auth] purgeClientStateOnLogout falló (se continúa):', error)
      clearStoredApiAuth()
    }

    // Hard reset de React en memoria (evita estado zombie en el mismo PC).
    if (typeof window !== 'undefined') {
      window.location.replace('/login')
    }

    return { ok: true }
  }, [user])

  useEffect(() => {
    if (!user?.sessionId) return

    const interval = window.setInterval(() => {
      refreshSession(user.sessionId).catch(() => undefined)
    }, 15 * 60 * 1000)

    return () => window.clearInterval(interval)
  }, [user?.sessionId])

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isLoading,
      needsWelcome: userNeedsWelcome(getStoredApiAuth()?.user),
      isTrialLimited: userHasTrialLimits(getStoredApiAuth()?.user),
      login,
      adoptApiSession,
      logout,
      refreshSessionUser,
      applySessionUser,
      can: (permission) => {
        // God Mode solo por correo maestro de la sesión, nunca por localStorage.
        if (isApiSuperAdmin(getStoredApiAuth()?.user) || isApiSuperAdmin(user as ApiSubscriptionUser)) {
          return true
        }
        if (permission === 'users.manage') {
          return canManageClinicTeam(user) || canManageClinicTeam(getStoredApiAuth()?.user)
        }
        return canWithEffectiveRole(permission, user?.role)
      },
      hasRole: (role) => {
        if (role === 'superadmin') {
          return isApiSuperAdmin(getStoredApiAuth()?.user) || isApiSuperAdmin(user as ApiSubscriptionUser)
        }
        const effective = getEffectiveRole(user?.role)
        return effective ? normalizeRole(effective) === normalizeRole(role) : false
      },
    }),
    [user, isLoading, login, adoptApiSession, logout, refreshSessionUser, applySessionUser],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth debe usarse dentro de AuthProvider')
  }
  return context
}
