import { Outlet, Link } from 'react-router-dom'
import { APP_NAME } from '@/constants/branding'
import { TopNavbar } from './TopNavbar'
import { AppBreadcrumbs } from './AppBreadcrumbs'
import { BackupReminderBanner } from './BackupReminderBanner'
import { SubscriptionRenewalBanner } from '@/components/SubscriptionRenewalBanner'
import { GlobalToastHost } from '@/components/ui/GlobalToastHost'
import { useAutoBackup } from '@/hooks/useAutoBackup'
import { useAuth } from '@/contexts/AuthContext'
import { getStoredApiAuth } from '@/services/apiAuthService'
import { userNeedsWelcome } from '@/utils/subscriptionAccess'

export function MainLayout() {
  useAutoBackup()
  const { isTrialLimited } = useAuth()
  const needsPlan = userNeedsWelcome(getStoredApiAuth()?.user)

  return (
    <div className="flex min-h-screen flex-col">
      <div className="print:hidden">
        <TopNavbar />
        {needsPlan && (
          <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-sm text-amber-950">
            Su cuenta está activa, pero aún no tiene prueba ni plan. Puede explorar la demo y
            activar acceso cuando quiera.{' '}
            <Link to="/demo" className="font-semibold underline">
              Ir a la demo
            </Link>
            {' · '}
            <Link to="/welcome-trial" className="font-semibold underline">
              Activar prueba
            </Link>
            {' · '}
            <Link to="/subscription-plans" className="font-semibold underline">
              Comprar plan
            </Link>
          </div>
        )}
        {isTrialLimited && !needsPlan && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-sm text-amber-950">
            Prueba de 7 días: 1 paciente y 1 nota de voz por casilla.{' '}
            <Link to="/welcome-trial" className="font-semibold underline">
              Ver planes
            </Link>
            {' · '}
            <Link to="/subscription-plans" className="font-semibold underline">
              Comprar plan
            </Link>
          </div>
        )}
        <SubscriptionRenewalBanner />
        <BackupReminderBanner />
      </div>
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 print:max-w-none print:p-0">
        <AppBreadcrumbs />
        <Outlet />
      </main>
      <footer className="border-t border-slate-200 bg-white py-3 text-center text-xs text-slate-500 print:hidden">
        {APP_NAME} — RIPS · Ley 527 · FHIR R4
      </footer>
      <div className="print:hidden">
        <GlobalToastHost />
      </div>
    </div>
  )
}
