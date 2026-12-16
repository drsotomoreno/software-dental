import { AgendaScheduler } from '@/components/agenda'
import { ErrorBoundary } from '@/components/common/ErrorBoundary'

/**
 * La grilla de agenda (citas/sillas/bloqueos) no depende del cifrado de patients.
 * Un fallo en el modal de pacientes no debe tumbar toda /agenda.
 */
export function AgendaPage() {
  return (
    <div>
      <h1 className="mb-6 text-2xl font-bold text-slate-900">Agenda Clínica</h1>
      <ErrorBoundary title="Error al cargar la agenda">
        <AgendaScheduler />
      </ErrorBoundary>
    </div>
  )
}
