import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { APP_INITIALS, APP_NAME } from '@/constants/branding'
import { useAuth } from '@/contexts/AuthContext'
import { BoldCheckoutButton } from '@/components/BoldCheckoutButton'
import { FiscalProfileSelector } from '@/components/onboarding'
import { persistClinicPerfilFiscal } from '@/services/fiscalProfileService'
import { getStoredApiAuth } from '@/services/apiAuthService'
import { getBillingModalitySettings } from '@/services/billingModalityService'
import {
  activateRethusTrial,
  isBoldCheckoutPlan,
  PAID_PLANS,
  TRIAL_DAYS,
} from '@/services/subscriptionService'
import {
  SUBSCRIPTION_PURCHASES_DISABLED_MESSAGE,
  SUBSCRIPTION_PURCHASES_ENABLED,
} from '../../shared/subscriptionPlans.js'
import { userHasTrialLimits, userNeedsWelcome } from '@/utils/subscriptionAccess'
import { normalizePerfilFiscal, type FiscalProfile } from '@/utils/fiscalProfile'

export function WelcomeTrialPage() {
  const navigate = useNavigate()
  const { user, applySessionUser, refreshSessionUser } = useAuth()
  const stored = getStoredApiAuth()
  const alreadyLimited = userHasTrialLimits(stored?.user)
  const needsPlan = userNeedsWelcome(stored?.user)

  const [documentNumber, setDocumentNumber] = useState(stored?.user?.documentNumber ?? '')
  const [rethusNumber, setRethusNumber] = useState(stored?.user?.rethusNumber ?? '')
  const [perfilFiscal, setPerfilFiscal] = useState<FiscalProfile>(() =>
    normalizePerfilFiscal(
      stored?.user?.perfilFiscal ?? getBillingModalitySettings().perfilFiscal,
    ),
  )
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [submitting, setSubmitting] = useState<'trial' | string | null>(null)

  const goApp = async () => {
    await refreshSessionUser()
    navigate('/app', { replace: true })
  }

  const savePerfilFiscal = async (next: FiscalProfile) => {
    await persistClinicPerfilFiscal(next, {
      user: user ?? undefined,
      applySessionUser,
    })
  }

  const handlePerfilFiscal = async (next: FiscalProfile) => {
    setPerfilFiscal(next)
    await savePerfilFiscal(next)
  }

  const handleTrial = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setInfo('')
    setSubmitting('trial')
    const result = await activateRethusTrial(documentNumber, rethusNumber)
    setSubmitting(null)
    if (!result.ok) {
      setError(result.error)
      return
    }
    setInfo(result.message)
    await savePerfilFiscal(perfilFiscal)
    await goApp()
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-dental-50 px-4 py-10">
      <div className="mx-auto max-w-6xl">
        <div className="mb-8 flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-dental-600 text-sm font-bold text-white">
            {APP_INITIALS}
          </div>
          <div>
            <p className="text-sm font-semibold text-dental-700">{APP_NAME}</p>
            <h1 className="text-2xl font-bold text-slate-900">Bienvenido. Active su acceso</h1>
          </div>
        </div>

        <section className="mb-8 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <p className="mb-4 text-xs font-semibold uppercase tracking-wide text-dental-700">
            Onboarding del odontólogo
          </p>
          <FiscalProfileSelector
            value={perfilFiscal}
            onChange={(next) => void handlePerfilFiscal(next)}
            disabled={Boolean(submitting)}
            title="Perfil fiscal"
            description="Elija cómo reportará RIPS y facturación. Si es profesional independiente por debajo de 3.500 UVT, no emite FEV."
          />
        </section>

        {alreadyLimited && !needsPlan && (
          <p className="mb-6 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Su prueba de {TRIAL_DAYS} días está activa con un paciente y una nota de voz por casilla.
            Puede continuar en el sistema o pasar a un plan de pago cuando lo desee.
          </p>
        )}

        <section className="mb-10 overflow-hidden rounded-2xl border-2 border-dental-600 bg-white shadow-sm">
          <div className="bg-dental-600 px-6 py-4 text-white">
            <p className="text-xs font-semibold uppercase tracking-wide text-dental-100">
              Recomendado para comenzar
            </p>
            <h2 className="text-xl font-bold">Prueba gratuita de {TRIAL_DAYS} días</h2>
            <p className="mt-1 text-sm text-dental-100">
              Valide su ReTHUS. Incluye 1 paciente y 1 nota de voz por casilla de dictado.
            </p>
          </div>
          <form onSubmit={handleTrial} className="grid gap-4 px-6 py-5 md:grid-cols-2">
            <div>
              <label className="label-field" htmlFor="trial-document">
                Número de documento de identidad
              </label>
              <input
                id="trial-document"
                className="input-field"
                required
                inputMode="numeric"
                autoComplete="off"
                placeholder="Ej. 79456123"
                value={documentNumber}
                onChange={(e) => setDocumentNumber(e.target.value)}
              />
            </div>
            <div>
              <label className="label-field" htmlFor="trial-rethus">
                Número de registro ReTHUS
              </label>
              <input
                id="trial-rethus"
                className="input-field"
                required
                autoComplete="off"
                placeholder="Ej. 438265"
                value={rethusNumber}
                onChange={(e) => setRethusNumber(e.target.value)}
              />
            </div>
            <p className="md:col-span-2 text-xs text-slate-500">
              El ReTHUS debe existir y estar asociado formalmente a ese documento en el directorio
              de talento humano en salud. Si los datos no coinciden, la prueba no se activa.
            </p>
            {error && (
              <p className="md:col-span-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
            )}
            {info && (
              <p className="md:col-span-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                {info}
              </p>
            )}
            <div className="md:col-span-2 flex flex-wrap items-center gap-3">
              <button type="submit" disabled={Boolean(submitting)} className="btn-primary">
                {submitting === 'trial' ? 'Validando ReTHUS...' : `Activar prueba de ${TRIAL_DAYS} días`}
              </button>
              {alreadyLimited && (
                <Link to="/app" className="text-sm font-semibold text-dental-700 hover:underline">
                  Continuar con la prueba
                </Link>
              )}
            </div>
          </form>
        </section>

        <h2 className="mb-4 text-lg font-semibold text-slate-800">Planes de suscripción</h2>
        {!SUBSCRIPTION_PURCHASES_ENABLED ? (
          <p className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            {SUBSCRIPTION_PURCHASES_DISABLED_MESSAGE}
          </p>
        ) : (
          <p className="mb-4 text-sm text-slate-600">
            Puede activar la prueba arriba o comprar un plan aquí (incluido Plan Pioneros) con Bold,
            sin salir de esta cuenta.
          </p>
        )}
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {PAID_PLANS.map((plan) => {
            const boldReady = SUBSCRIPTION_PURCHASES_ENABLED && isBoldCheckoutPlan(plan.id)
            return (
              <article
                key={plan.id}
                className={`flex flex-col rounded-2xl border bg-white p-5 shadow-sm ${
                  plan.featured ? 'border-dental-600 ring-2 ring-dental-200' : 'border-slate-200'
                }`}
              >
                {plan.featured && (
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-dental-700">
                    El más elegido
                  </p>
                )}
                <h3 className="text-lg font-bold text-slate-900">{plan.name}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{plan.blurb}</p>
                <p className="mt-3 text-2xl font-bold text-dental-700">
                  {plan.priceLabel}
                  {plan.period ? (
                    <span className="text-sm font-normal text-slate-500"> {plan.period}</span>
                  ) : null}
                </p>
                <ul className="mt-4 flex-1 space-y-2 text-sm text-slate-600">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex gap-2">
                      <span className="text-green-600">✓</span>
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-5">
                  {boldReady ? (
                    <BoldCheckoutButton
                      planId={plan.id}
                      planName={plan.name}
                      label={plan.cta}
                      className={`inline-flex w-full items-center justify-center rounded-lg px-4 py-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60 ${
                        plan.featured
                          ? 'bg-dental-600 text-white hover:bg-dental-700'
                          : 'bg-slate-800 text-white hover:bg-slate-900'
                      }`}
                    />
                  ) : (
                    <Link
                      to={`/subscription-plans?plan=${encodeURIComponent(plan.id)}`}
                      className={`inline-flex w-full items-center justify-center rounded-lg px-4 py-2.5 text-sm font-medium ${
                        plan.featured ? 'btn-primary' : 'btn-secondary'
                      }`}
                    >
                      Ver plan
                    </Link>
                  )}
                </div>
              </article>
            )
          })}
        </div>
        <p className="mt-4 text-center text-sm text-slate-500">
          <Link to="/subscription-plans" className="font-semibold text-dental-700 hover:underline">
            Ver detalle de tarifas y checkout Bold
          </Link>
          {' · '}
          <Link to="/demo" className="font-semibold text-dental-700 hover:underline">
            Volver a la demo
          </Link>
        </p>
      </div>
    </div>
  )
}
