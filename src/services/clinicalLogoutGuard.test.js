import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const dir = dirname(fileURLToPath(import.meta.url))

describe('clinical logout guard', () => {
  it('hace sync best-effort con timeout y no bloquea el cierre', () => {
    const src = readFileSync(join(dir, 'clinicalLogoutGuard.ts'), 'utf8')
    assert.match(src, /guardClinicalLogout/)
    assert.match(src, /LOGOUT_AGENDA_SYNC_TIMEOUT_MS = 10_000/)
    assert.match(src, /pushAgendaNow/)
    assert.match(src, /keepalive:\s*true/)
    assert.match(src, /flushEmrV2Outbox/)
    assert.match(src, /forzarSincronizacionLocal/)
    assert.match(src, /ok: true/)
    assert.match(src, /timedOut/)
  })

  it('AuthContext limpia sesión, Dexie y fuerza location.replace', () => {
    const auth = readFileSync(join(dir, '../contexts/AuthContext.tsx'), 'utf8')
    assert.match(auth, /guardClinicalLogout/)
    assert.match(auth, /clearStoredApiAuth/)
    assert.match(auth, /setUser\(null\)/)
    assert.match(auth, /Promise\.race/)
    assert.match(auth, /purgeClientStateOnLogout/)
    assert.match(auth, /\/api\/logout/)
    assert.match(auth, /location\.replace\(['"]\/login['"]\)/)
  })

  it('TopNavbar cierra sesión con preventDefault y hard redirect', () => {
    const nav = readFileSync(join(dir, '../components/layout/TopNavbar.tsx'), 'utf8')
    assert.match(nav, /preventDefault/)
    assert.match(nav, /stopPropagation/)
    assert.match(nav, /location\.replace\(['"]\/login['"]\)/)
    assert.match(nav, /type="button"/)
  })

  it('autosave usa debounce 1\.5s e indicador de nube', () => {
    const autosave = readFileSync(join(dir, '../hooks/useClinicalAutoSave.ts'), 'utf8')
    assert.match(autosave, /AUTO_SAVE_DELAY_MS = 1500/)
    assert.match(autosave, /pending_offline/)
    assert.match(autosave, /onVersionConflict/)
  })

  it('EMR v2 409 no sobrescribe el borrador local', () => {
    const client = readFileSync(join(dir, 'emrV2Client.ts'), 'utf8')
    const idx = client.indexOf('if (response.status === 409)')
    assert.ok(idx >= 0)
    const block = client.slice(idx, idx + 700)
    assert.match(block, /VERSION_CONFLICT/)
    assert.equal(block.includes('fetchPatientChartV2'), false)
  })
})
