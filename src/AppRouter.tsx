import { lazy, Suspense, type ReactNode } from 'react'
import { createBrowserRouter, RouterProvider } from 'react-router-dom'
import { GlobalErrorBoundary } from '@/components/common/GlobalErrorBoundary'

const ClinicalApp = lazy(() => import('./ClinicalApp'))
const KioskLayout = lazy(() => import('./kiosk/KioskLayout'))
const KioskApp = lazy(() => import('./kiosk/KioskApp'))

function RouteFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-600">
      Cargando…
    </div>
  )
}

function withSuspense(element: ReactNode) {
  return <Suspense fallback={<RouteFallback />}>{element}</Suspense>
}

/**
 * Director de tráfico con data router (React Router 7).
 * useBlocker en la ficha clínica requiere RouterProvider.
 * ClinicalApp (Dexie, Auth, sync) solo se descarga fuera de /kiosco.
 */
const router = createBrowserRouter([
  {
    path: '/kiosco/:clinicId/:token',
    element: withSuspense(<KioskLayout />),
    children: [{ index: true, element: withSuspense(<KioskApp />) }],
  },
  {
    path: '*',
    element: withSuspense(<ClinicalApp />),
  },
])

export function AppRouter() {
  return (
    <GlobalErrorBoundary>
      <RouterProvider router={router} />
    </GlobalErrorBoundary>
  )
}
