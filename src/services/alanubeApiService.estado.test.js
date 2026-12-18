import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  alanubeEstadoLabel,
  alanubeEstadoPanelClass,
  alanubePackageUrl,
  hasAlanubeDownloadUrl,
  isAlanubeAcceptedEstado,
  needsAlanubePackageRefresh,
} from './alanubeEstadoUi.js'

function fakeJwt(expUnix) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ exp: expUnix })).toString('base64url')
  return `${header}.${payload}.sig`
}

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

  it('prioriza ZIP vigente y pide refresco si zip es nulo o expiró', () => {
    const zip = `https://api.alegra.com/e-provider/col/v1/files/download?token=${fakeJwt(Math.floor(Date.now() / 1000) + 1800)}`
    assert.equal(
      alanubePackageUrl({ zip_url: zip, pdf_url: 'https://example.com/old.pdf' }),
      zip,
    )
    assert.equal(needsAlanubePackageRefresh({ estado: 'ACCEPTED', zip_url: zip }), false)
    assert.equal(needsAlanubePackageRefresh({ estado: 'ACCEPTED_WITH_OBSERVATIONS', zip_url: null }), true)
    const stale = `https://api.alegra.com/e-provider/col/v1/files/download?token=${fakeJwt(Math.floor(Date.now() / 1000) - 5)}`
    assert.equal(alanubePackageUrl({ zip_url: stale, pdf_url: null }), '')
    assert.equal(needsAlanubePackageRefresh({ estado: 'ACCEPTED', zip_url: stale }), true)
  })
})
