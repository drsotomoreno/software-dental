export type FacturaRipsAlanubeCore = {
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

export function numeroCompletoAlanube(factura: { prefijo?: string | null; numero?: string | number | null }): string

export function facturaAlanubeListaParaRips(
  factura:
    | {
        estado?: string | null
        estado_dian?: string | null
        cufe?: string | null
      }
    | null
    | undefined,
): boolean

export function alanubeComoFacturaRips(factura: {
  id: string
  prefijo?: string | null
  numero?: string | number | null
  created_at?: string | null
  total?: number | null
  cufe?: string | null
  paciente_id?: string | null
  historia_clinica_id?: string | null
  estado?: string | null
  estado_dian?: string | null
}): FacturaRipsAlanubeCore | null

export function cufeDesdeFacturasAlanube(
  facturas: Array<{
    id?: string
    cufe?: string | null
    estado?: string | null
    estado_dian?: string | null
    invoiceNumber?: string | null
    prefijo?: string | null
    numero?: string | number | null
  }>,
  hints?: { facturaId?: string | null; numFactura?: string | null },
): string

export function alinearFacturaAlanubeConPaciente<T extends { patientId: string }>(
  factura: T,
  patient: { id?: string | number | null; syncId?: string | null } | null | undefined,
): T
