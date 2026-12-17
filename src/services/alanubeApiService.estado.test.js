import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  alanubeEstadoLabel,
  alanubeEstadoPanelClass,
  hasAlanubeDownloadUrl,
  isAlanubeAcceptedEstado,
} from './alanubeEstadoUi.js'

describe('alanube estado UI helpers', () => {
  it('trata ACCEPTED_WITH_OBSERVATIONS como aceptada informativa', () => {
    assert.equal(isAlanubeAcceptedEstado('ACCEPTED_WITH_OBSERVATIONS'), true)
    assert.match(
      alanubeEstadoLabel('ACCEPTED_WITH_OBSERVATIONS', 'ABC123456789XYZ'),
      /Aceptada con observaciones/,
    )
    assert.match(alanubeEstadoPanelClass('ACCEPTED_WITH_OBSERVATIONS'), /amber/)
    assert.doesNotMatch(alanubeEstadoPanelClass('ACCEPTED_WITH_OBSERVATIONS'), /red/)
  })

  it('muestra ACCEPTED en tono éxito', () => {
    assert.equal(isAlanubeAcceptedEstado('ACCEPTED'), true)
    assert.match(alanubeEstadoLabel('ACCEPTED', 'CUFE1234567890'), /Aceptada/)
    assert.match(alanubeEstadoPanelClass('ACCEPTED'), /emerald/)
  })

  it('oculta PDF cuando url es null o vacía', () => {
    assert.equal(hasAlanubeDownloadUrl(null), false)
    assert.equal(hasAlanubeDownloadUrl(''), false)
    assert.equal(hasAlanubeDownloadUrl('   '), false)
    assert.equal(hasAlanubeDownloadUrl('https://example.com/f.pdf'), true)
  })
})
