/**
 * Evita que un push de ficha vacía (shell de hidratación) borre anamnesis
 * o presupuesto que ya estaban guardados.
 */
import { anamnesisHasContent } from './clinicalRecordGuard.js'
import { preferGeneralBudgetSections } from './clinicalBudgetMerge.js'
import { isTabletAnamnesis, tabletAnswersToAnamnesis } from './kioskIntakeBridge.js'

/**
 * @param {Record<string, unknown>|null|undefined} previousForm
 * @param {Record<string, unknown>|null|undefined} form
 */
export function keepRicherClinicalForm(previousForm, form) {
  if (!form || typeof form !== 'object') return form
  if (!previousForm || typeof previousForm !== 'object') return form
  let next = form
  let changed = false
  if (anamnesisHasContent(previousForm.anamnesis) && !anamnesisHasContent(form.anamnesis)) {
    next = { ...next, anamnesis: previousForm.anamnesis }
    changed = true
  } else if (isTabletAnamnesis(previousForm.anamnesis) && !anamnesisHasContent(form.anamnesis)) {
    next = { ...next, anamnesis: tabletAnswersToAnamnesis(form.anamnesis, previousForm.anamnesis) }
    changed = true
  }
  const prevItems = Array.isArray(previousForm.budgetItems) ? previousForm.budgetItems : []
  const nextItems = Array.isArray(next.budgetItems) ? next.budgetItems : []
  const prevHasBudget = prevItems.some((item) => String(item?.procedure || '').trim())
  const nextHasBudget = nextItems.some((item) => String(item?.procedure || '').trim())
  if (prevHasBudget && !nextHasBudget) {
    const budget = preferGeneralBudgetSections(previousForm, next)
    next = { ...next, budgetItems: budget.budgetItems, budget: budget.budget }
    changed = true
  }
  return changed ? next : form
}
