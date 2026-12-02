/**
 * Lectura híbrida para la sección unificada
 * «7. Plan de Tratamiento y Presupuesto».
 *
 * Mantiene `treatmentPlan` y `budgetItems` como fuentes persistidas
 * (retrocompatibilidad médico-legal). Solo fusiona en memoria para la UI:
 * - Filas del plan (autoridad clínica + proyección a presupuesto).
 * - Huérfanas del presupuesto (registros antiguos sin vínculo al plan).
 */
import type { BudgetLineItem, TreatmentPlanItem } from '../types/clinicalRecord.ts'
import { omitOrthodonticsPackageBudgetLines } from './orthodonticsBudgetLines.ts'

export type UnifiedPlanBudgetKind = 'plan' | 'budget_orphan'

export interface UnifiedPlanBudgetRow {
  kind: UnifiedPlanBudgetKind
  /** Id estable de la fila visible (plan.id o budget.id). */
  rowId: string
  planItem?: TreatmentPlanItem
  budgetItem?: BudgetLineItem
  /** Vista editable unificada (misma forma que TreatmentPlanItem). */
  view: TreatmentPlanItem
}

function budgetLineToPlanView(line: BudgetLineItem): TreatmentPlanItem {
  return {
    id: line.id,
    phase: 'fase_ii',
    procedure: line.procedure ?? '',
    cupsCode: line.cupsCode,
    toothNumber: line.toothNumber,
    fdiQuadrant: line.fdiQuadrant,
    arch: line.arch,
    anatomicalZone: line.anatomicalZone,
    quantity: line.quantity ?? 1,
    unitPrice: line.unitPrice ?? 0,
    diagnosisCode: line.diagnosisCode,
    diagnosisDescription: line.diagnosisDescription,
    patientApproved: 'pendiente',
    executionStatus: 'pendiente',
    source: line.source === 'manual' || !line.source ? 'manual' : 'sugerencia',
  }
}

function planIdsCoveredByBudget(
  treatmentPlan: TreatmentPlanItem[],
  budgetItems: BudgetLineItem[],
): Set<string> {
  const planIds = new Set(treatmentPlan.map((item) => item.id))
  const covered = new Set<string>()
  for (const line of budgetItems) {
    if (line.treatmentPlanItemId && planIds.has(line.treatmentPlanItemId)) {
      covered.add(line.treatmentPlanItemId)
    }
  }
  return covered
}

/** Líneas de presupuesto sin vínculo usable a una fila del plan. */
export function listBudgetOrphanLines(
  treatmentPlan: Array<TreatmentPlanItem | null | undefined> | null | undefined,
  budgetItems: Array<BudgetLineItem | null | undefined> | null | undefined,
): BudgetLineItem[] {
  const { treatmentPlan: safePlan, budgetItems: safeBudget } = sanitizePlanBudgetSourceLists(
    treatmentPlan,
    budgetItems,
  )
  const clinical = omitOrthodonticsPackageBudgetLines(safeBudget, safePlan)
  const planIds = new Set(safePlan.map((item) => item.id).filter(Boolean))
  return clinical.filter((line) => {
    if (!line.treatmentPlanItemId) return true
    return !planIds.has(line.treatmentPlanItemId)
  })
}

/** Filtra null/undefined y garantiza rowId string (planes kiosk a veces llegan sin id). */
export function sanitizePlanBudgetSourceLists(
  treatmentPlan: Array<TreatmentPlanItem | null | undefined> | null | undefined,
  budgetItems: Array<BudgetLineItem | null | undefined> | null | undefined = [],
): { treatmentPlan: TreatmentPlanItem[]; budgetItems: BudgetLineItem[] } {
  const plan = (Array.isArray(treatmentPlan) ? treatmentPlan : []).filter(
    (item): item is TreatmentPlanItem => Boolean(item) && typeof item === 'object',
  )
  const budget = (Array.isArray(budgetItems) ? budgetItems : []).filter(
    (item): item is BudgetLineItem => Boolean(item) && typeof item === 'object',
  )
  return { treatmentPlan: plan, budgetItems: budget }
}

/**
 * True solo si el menú autocomplete está abierto para esa fila/campo.
 * No usar `openMenu?.id === rowId && openMenu.field`: si ambos lados son
 * undefined/null, el && evalúa `null.field` y tumba la ficha.
 */
export function isAutocompleteMenuOpen(
  openMenu: { id: string; field: string } | null | undefined,
  rowId: string | null | undefined,
  field: 'cie' | 'cups',
): boolean {
  if (!openMenu || rowId == null || rowId === '') return false
  return openMenu.id === rowId && openMenu.field === field
}

/**
 * Filas para la tabla maestra unificada.
 * No escribe en Dexie/Postgres: solo proyección de lectura.
 */
export function resolveUnifiedTreatmentBudgetRows(
  treatmentPlan: Array<TreatmentPlanItem | null | undefined> | null | undefined,
  budgetItems: Array<BudgetLineItem | null | undefined> | null | undefined = [],
): UnifiedPlanBudgetRow[] {
  const { treatmentPlan: safePlan, budgetItems: safeBudget } = sanitizePlanBudgetSourceLists(
    treatmentPlan,
    budgetItems,
  )

  const planRows: UnifiedPlanBudgetRow[] = safePlan.map((item, index) => {
    const rowId = String(item.id || `plan-anon-${index}`)
    return {
      kind: 'plan' as const,
      rowId,
      planItem: item,
      view: item.id ? item : { ...item, id: rowId },
    }
  })

  const orphans = listBudgetOrphanLines(safePlan, safeBudget)
  const orphanRows: UnifiedPlanBudgetRow[] = orphans.map((line, index) => {
    const rowId = String(line.id || `budget-anon-${index}`)
    const withId = line.id ? line : { ...line, id: rowId }
    return {
      kind: 'budget_orphan' as const,
      rowId,
      budgetItem: withId,
      view: budgetLineToPlanView(withId),
    }
  })

  // Evita duplicar visualmente si un huérfano ya aparece como plan por id coincidente.
  const planRowIds = new Set(planRows.map((row) => row.rowId))
  const uniqueOrphans = orphanRows.filter((row) => !planRowIds.has(row.rowId))

  void planIdsCoveredByBudget
  return [...planRows, ...uniqueOrphans]
}

/** Aplica un patch de vista a una línea huérfana del presupuesto. */
export function patchBudgetOrphanLine(
  budgetItems: BudgetLineItem[],
  orphanId: string,
  patch: Partial<TreatmentPlanItem>,
): BudgetLineItem[] {
  return budgetItems.map((line) => {
    if (line.id !== orphanId) return line
    return {
      ...line,
      procedure: patch.procedure ?? line.procedure,
      cupsCode: patch.cupsCode !== undefined ? patch.cupsCode : line.cupsCode,
      toothNumber: patch.toothNumber !== undefined ? patch.toothNumber : line.toothNumber,
      fdiQuadrant: patch.fdiQuadrant !== undefined ? patch.fdiQuadrant : line.fdiQuadrant,
      arch: patch.arch !== undefined ? patch.arch : line.arch,
      anatomicalZone:
        patch.anatomicalZone !== undefined ? patch.anatomicalZone : line.anatomicalZone,
      quantity: patch.quantity !== undefined ? patch.quantity : line.quantity,
      unitPrice: patch.unitPrice !== undefined ? patch.unitPrice : line.unitPrice,
      diagnosisCode:
        patch.diagnosisCode !== undefined ? patch.diagnosisCode : line.diagnosisCode,
      diagnosisDescription:
        patch.diagnosisDescription !== undefined
          ? patch.diagnosisDescription
          : line.diagnosisDescription,
    }
  })
}
