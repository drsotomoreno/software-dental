import { listAlanubeFacturas, type AlanubeFactura } from '@/services/alanubeApiService'
import { patientIdentityKeys } from '@/utils/patientId'
import type { Patient } from '@/types/patient'
import {
  alanubeComoFacturaRips,
  alinearFacturaAlanubeConPaciente,
  cufeDesdeFacturasAlanube,
  facturaAlanubeListaParaRips,
  numeroCompletoAlanube,
} from '@/services/alanubeRipsBridgeCore.js'

export type FacturaRipsAlanube = {
  id: string
  invoiceNumber: string
  issueDate: string
  netPayable: number
  status: 'accepted'
  cufe: string
  patientId: string
  clinicalRecordIds: string[]
  items: Array<{ description: string }>
}

export {
  alanubeComoFacturaRips,
  alinearFacturaAlanubeConPaciente,
  cufeDesdeFacturasAlanube,
  facturaAlanubeListaParaRips,
  numeroCompletoAlanube,
}

function dedupeFacturas(rows: FacturaRipsAlanube[]): FacturaRipsAlanube[] {
  const seen = new Set<string>()
  const out: FacturaRipsAlanube[] = []
  for (const row of rows) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    out.push(row)
  }
  return out
}

export async function listarFacturasAlanubeParaRips(pacienteIds: string[]): Promise<FacturaRipsAlanube[]> {
  const ids = [...new Set(pacienteIds.map((id) => String(id || '').trim()).filter(Boolean))]
  if (ids.length === 0) return []
  const groups = await Promise.all(
    ids.map((pacienteId) => listAlanubeFacturas({ pacienteId }).catch(() => [] as AlanubeFactura[])),
  )
  return dedupeFacturas(
    groups
      .flat()
      .map((factura) => alanubeComoFacturaRips(factura))
      .filter((item): item is FacturaRipsAlanube => Boolean(item)),
  )
}

/** Busca FEV Alanube con las claves locales del paciente (id Dexie, syncId UUID, documento). */
export async function listarFacturasAlanubeDePacientes(
  patients: Array<Pick<Patient, 'id' | 'syncId' | 'documentNumber' | 'kioskOriginId' | 'legacyNumericIds'>>,
): Promise<FacturaRipsAlanube[]> {
  const groups = await Promise.all(
    patients.map(async (patient) => {
      const rows = await listarFacturasAlanubeParaRips(patientIdentityKeys(patient))
      return rows.map((row) => alinearFacturaAlanubeConPaciente(row, patient))
    }),
  )
  return dedupeFacturas(groups.flat())
}
