import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  isAutocompleteMenuOpen,
  listBudgetOrphanLines,
  patchBudgetOrphanLine,
  resolveUnifiedTreatmentBudgetRows,
  sanitizePlanBudgetSourceLists,
} from './unifiedTreatmentBudget.ts'

describe('unifiedTreatmentBudget hybrid read', () => {
  it('isAutocompleteMenuOpen no lee .field cuando openMenu es null y rowId falta', () => {
    // Réplica del crash Gasca: openMenu null + plan sin id → undefined === undefined.
    assert.equal(isAutocompleteMenuOpen(null, undefined, 'cie'), false)
    assert.equal(isAutocompleteMenuOpen(undefined, undefined, 'cups'), false)
    assert.equal(isAutocompleteMenuOpen(null, '', 'cie'), false)
    assert.equal(
      isAutocompleteMenuOpen({ id: 'plan-1', field: 'cie' }, 'plan-1', 'cie'),
      true,
    )
    assert.equal(
      isAutocompleteMenuOpen({ id: 'plan-1', field: 'cie' }, 'plan-1', 'cups'),
      false,
    )
  })

  it('carga con treatmentPlan que incluye null y filas sin id no revienta', () => {
    const rows = resolveUnifiedTreatmentBudgetRows(
      [
        null,
        {
          phase: 'fase_ii',
          procedure: 'diseño',
          quantity: 1,
          unitPrice: 4000000,
          anatomicalZone: 'General',
          patientApproved: 'pendiente',
          executionStatus: 'pendiente',
        },
        undefined,
      ],
      [null, { id: 'bud-1', procedure: 'Profilaxis', quantity: 1, unitPrice: 1, source: 'manual' }],
    )
    assert.equal(rows.length, 2)
    assert.equal(rows[0].kind, 'plan')
    assert.match(rows[0].rowId, /^plan-anon-/)
    assert.equal(rows[0].view.procedure, 'diseño')
    assert.equal(rows[1].kind, 'budget_orphan')
    assert.equal(rows[1].rowId, 'bud-1')
    const sanitized = sanitizePlanBudgetSourceLists(
      [null, { id: 'p1', phase: 'fase_ii', procedure: 'x', quantity: 1, unitPrice: 0, patientApproved: 'pendiente', executionStatus: 'pendiente' }],
      [null],
    )
    assert.equal(sanitized.treatmentPlan.length, 1)
    assert.equal(sanitized.budgetItems.length, 0)
  })

  it('keeps plan rows and surfaces budget orphans without duplicating linked lines', () => {
    const plan = [
      {
        id: 'plan-1',
        phase: 'fase_ii',
        procedure: 'Resina',
        cupsCode: '890301',
        quantity: 1,
        unitPrice: 80000,
        patientApproved: 'pendiente',
        executionStatus: 'pendiente',
      },
    ]
    const budgetItems = [
      {
        id: 'bud-1',
        treatmentPlanItemId: 'plan-1',
        procedure: 'Resina',
        cupsCode: '890301',
        quantity: 1,
        unitPrice: 80000,
        source: 'treatment_plan',
      },
      {
        id: 'bud-orphan',
        procedure: 'Profilaxis',
        cupsCode: '997102',
        quantity: 1,
        unitPrice: 50000,
        source: 'manual',
      },
    ]

    const rows = resolveUnifiedTreatmentBudgetRows(plan, budgetItems)
    assert.equal(rows.length, 2)
    assert.equal(rows[0].kind, 'plan')
    assert.equal(rows[0].rowId, 'plan-1')
    assert.equal(rows[1].kind, 'budget_orphan')
    assert.equal(rows[1].rowId, 'bud-orphan')
    assert.equal(listBudgetOrphanLines(plan, budgetItems).length, 1)
  })

  it('patches orphan unit price without touching the global catalog shape', () => {
    const budgetItems = [
      {
        id: 'bud-orphan',
        procedure: 'Profilaxis',
        cupsCode: '997102',
        quantity: 1,
        unitPrice: 50000,
        source: 'manual',
      },
    ]
    const next = patchBudgetOrphanLine(budgetItems, 'bud-orphan', { unitPrice: 45000 })
    assert.equal(next[0].unitPrice, 45000)
    assert.equal(next[0].procedure, 'Profilaxis')
  })
})
