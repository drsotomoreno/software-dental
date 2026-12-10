import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Archive,
  BellRing,
  BookOpen,
  Bot,
  CalendarDays,
  CircleDollarSign,
  ClipboardList,
  FileText,
  HardDrive,
  LayoutDashboard,
  MessageSquare,
  Package,
  Receipt,
  ShieldCheck,
  Stethoscope,
  UserPlus,
  UserX,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { APP_NAME } from '@/constants/branding'
import { EditableHomeTitle } from '@/components/home/EditableHomeTitle'
import { useAuth } from '@/contexts/AuthContext'
import { fetchWhatsappStatus } from '@/services/whatsappApiService'
import type { Permission } from '@/utils/permissions'
import { sessionIsSuperAdmin } from '@/utils/superadminAccess'

type DashAccent = 'patients' | 'clinical' | 'billing' | 'admin' | 'whatsapp'

type DashAction = {
  label: string
  to: string
  permission?: Permission
  /** Superadmin only (God Mode) */
  superAdminOnly?: boolean
  icon: LucideIcon
  primary?: boolean
  /** Badge numérico a la derecha (p. ej. inasistencias pendientes). */
  badgeCount?: number
}

type DashCard = {
  title: string
  description: string
  accent: DashAccent
  titleClassName?: string
  actions: DashAction[]
}

const DASHBOARD_CARDS: DashCard[] = [
  {
    title: 'Pacientes',
    description: 'Registro y seguimiento del flujo clínico',
    accent: 'patients',
    actions: [
      {
        label: 'Nuevo Paciente',
        to: '/pacientes/nuevo',
        permission: 'patients.write',
        icon: UserPlus,
        primary: true,
      },
      {
        label: 'Pacientes Activos',
        to: '/pacientes',
        permission: 'patients.read',
        icon: Users,
      },
      {
        label: 'Pacientes Valorados',
        to: '/pacientes-valorados',
        permission: 'patients.read',
        icon: ClipboardList,
      },
      {
        label: 'Pacientes Terminados',
        to: '/pacientes-terminados',
        permission: 'patients.read',
        icon: Archive,
      },
    ],
  },
  {
    title: 'Gestión Clínica',
    description: 'Agenda y acceso a la historia clínica',
    accent: 'clinical',
    actions: [
      {
        label: 'Agenda',
        to: '/agenda',
        permission: 'agenda.read',
        icon: CalendarDays,
      },
      {
        label: 'Historia Clínica',
        to: '/portabilidad',
        permission: 'export.portability',
        icon: Stethoscope,
      },
    ],
  },
  {
    title: 'Facturación y RIPS',
    description: 'Tarifas, cuentas y reporte normativo',
    accent: 'billing',
    actions: [
      {
        label: 'Mis Precios y Procedimientos',
        to: '/precios',
        permission: 'prices.manage',
        icon: CircleDollarSign,
      },
      {
        label: 'Mis Cuentas y Facturas',
        to: '/cuentas-facturas',
        permission: 'invoices.read',
        icon: Receipt,
      },
      {
        label: 'RIPS',
        to: '/rips',
        permission: 'export.rips',
        icon: FileText,
      },
    ],
  },
  {
    title: 'Administración',
    description: 'Usuarios, catálogos, respaldos y auditoría',
    accent: 'admin',
    actions: [
      {
        label: 'Registros / Ventas',
        to: '/superadmin/registros',
        superAdminOnly: true,
        icon: Users,
      },
      {
        label: 'Gestión de Usuarios',
        to: '/usuarios',
        permission: 'users.manage',
        icon: Users,
      },
      {
        label: 'Catálogos',
        to: '/catalogos',
        permission: 'catalogs.manage',
        icon: BookOpen,
      },
      {
        label: 'Copias',
        to: '/respaldos',
        permission: 'backups.manage',
        icon: HardDrive,
      },
      {
        label: 'Auditoría',
        to: '/auditoria',
        permission: 'audit.read',
        icon: ShieldCheck,
      },
    ],
  },
  {
    title: 'WhatsApp y Chatbot',
    description: 'Recordatorios automáticos, atención 24/7 y lista de inasistencias',
    accent: 'whatsapp',
    titleClassName: 'text-emerald-600',
    actions: [
      {
        label: 'Chatbot 24/7',
        to: '/whatsapp-chatbot?section=chatbot',
        permission: 'whatsapp.manage',
        icon: Bot,
      },
      {
        label: 'Recordatorios Citas',
        to: '/whatsapp-chatbot?section=reminders',
        permission: 'whatsapp.manage',
        icon: BellRing,
      },
      {
        label: 'Lista Inasistencias',
        to: '/whatsapp-chatbot?section=no-shows',
        permission: 'whatsapp.manage',
        icon: UserX,
      },
      {
        label: 'Paquetes y Saldo',
        to: '/whatsapp-chatbot?section=packages',
        permission: 'whatsapp.manage',
        icon: Package,
      },
    ],
  },
]

function actionVisible(
  action: DashAction,
  can: (p: Permission) => boolean,
  isSuperAdmin: boolean,
): boolean {
  if (action.superAdminOnly) return isSuperAdmin
  if (!action.permission) return true
  // Evita duplicar «Gestión de Usuarios» cuando el superadmin ya tiene el acceso global
  if (action.permission === 'users.manage' && isSuperAdmin) return false
  return can(action.permission)
}

function DashActionButton({ action }: { action: DashAction }) {
  const Icon = action.icon
  const badge =
    typeof action.badgeCount === 'number' && action.badgeCount > 0 ? action.badgeCount : null

  if (action.primary) {
    return (
      <Link
        to={action.to}
        className="dash-action-primary inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
      >
        <Icon className="h-4 w-4 shrink-0" strokeWidth={2.25} aria-hidden />
        {action.label}
      </Link>
    )
  }

  return (
    <Link
      to={action.to}
      className="dash-action-secondary group inline-flex w-full items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-medium text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
    >
      <span className="dash-action-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-lg">
        <Icon className="h-4 w-4" strokeWidth={2.25} aria-hidden />
      </span>
      <span className="min-w-0 flex-1 leading-snug">{action.label}</span>
      {badge != null ? (
        <span
          className="ml-auto inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-bold text-white"
          aria-label={`${badge} pendientes`}
        >
          {badge > 99 ? '99+' : badge}
        </span>
      ) : null}
    </Link>
  )
}

export function HomePage() {
  const { can, user, hasRole } = useAuth()
  const isSuperAdmin = hasRole('superadmin')
  const showControlPanel = sessionIsSuperAdmin(user)
  const [pendingNoShows, setPendingNoShows] = useState(0)

  useEffect(() => {
    let cancelled = false
    void fetchWhatsappStatus()
      .then((status) => {
        if (!cancelled) setPendingNoShows(Number(status.pending_manual_call) || 0)
      })
      .catch(() => {
        if (!cancelled) setPendingNoShows(0)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const visibleCards = DASHBOARD_CARDS.map((card) => ({
    ...card,
    actions: card.actions
      .filter((action) => actionVisible(action, can, isSuperAdmin))
      .map((action) =>
        action.to.includes('section=no-shows')
          ? { ...action, badgeCount: pendingNoShows }
          : action,
      ),
  })).filter((card) => card.actions.length > 0)

  return (
    <div className="dash-home space-y-6">
      <div>
        <h1 className="dash-home-title text-2xl font-bold tracking-tight">
          Bienvenido a {APP_NAME}
        </h1>
        <p className="mt-1 text-slate-600">
          Acceso directo a todas las funciones — un clic, sin menús ocultos
        </p>
        <EditableHomeTitle userId={user?.id} />
      </div>

      {showControlPanel && (
        <section
          className="dash-card rounded-2xl bg-white p-5"
          data-accent="platform"
          aria-labelledby="superadmin-panel-title"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-sky-700">
                Solo superadministrador
              </p>
              <h2 id="superadmin-panel-title" className="dash-card-title mt-1 text-base font-semibold">
                Panel de Control mihistoriadental
              </h2>
              <p className="mt-1 max-w-2xl text-sm text-slate-500">
                Clínicas, suscripciones, monitoreo DIAN/RIPS e infraestructura de la plataforma.
              </p>
            </div>
            <Link
              to="/superadmin"
              className="dash-action-primary inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold text-white"
            >
              <LayoutDashboard className="h-4 w-4" aria-hidden />
              Abrir panel
            </Link>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-5">
        {visibleCards.map((card) => (
          <section
            key={card.title}
            className="dash-card flex flex-col rounded-2xl bg-white p-5"
            data-accent={card.accent}
            aria-labelledby={`dash-card-${card.title}`}
          >
            <header className="mb-4 border-b border-slate-100/80 pb-3">
              <h2
                id={`dash-card-${card.title}`}
                className={`dash-card-title text-base font-semibold tracking-tight whitespace-nowrap ${
                  card.titleClassName || 'text-slate-900'
                }`}
              >
                {card.accent === 'whatsapp' ? (
                  <span className="inline-flex items-center gap-1.5">
                    <MessageSquare className="h-4 w-4 shrink-0" aria-hidden />
                    {card.title}
                  </span>
                ) : (
                  card.title
                )}
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-slate-500">{card.description}</p>
            </header>

            <div className="flex flex-1 flex-col gap-2">
              {card.actions.map((action) => (
                <DashActionButton key={`${action.to}-${action.label}`} action={action} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
