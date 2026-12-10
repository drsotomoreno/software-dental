/**
 * Regresión: la tarjeta «Correo de verificación» y sus endpoints solo para
 * superadmin (cuenta maestra). Admin de clínica / demo / otros roles no la ven.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

async function readSrc(rel) {
  return readFile(join(root, rel), 'utf8')
}

test('MailSettingsPanel solo se monta desde ProfilePage con canManagePlatformMailSettings', async () => {
  const profile = await readSrc('src/pages/ProfilePage.tsx')
  assert.match(profile, /canManagePlatformMailSettings/)
  assert.match(profile, /canManagePlatformMailSettings\(\)\s*\?\s*<MailSettingsPanel/)
  assert.doesNotMatch(profile, /sessionIsSuperAdmin\(user\)/)
  const elsewhere = await readSrc('src/ClinicalApp.tsx')
  assert.doesNotMatch(elsewhere, /MailSettingsPanel/)
})

test('MailSettingsPanel exige canManagePlatformMailSettings y retorna null si no aplica', async () => {
  const src = await readSrc('src/components/settings/MailSettingsPanel.tsx')
  assert.match(src, /canManagePlatformMailSettings/)
  assert.match(src, /if\s*\(\s*!allowed\s*\)\s*return\s*null/)
  assert.match(src, /Correo de verificación/)
})

test('canManagePlatformMailSettings exige token real + email maestro + rol superadmin', async () => {
  const src = await readSrc('src/utils/superadminAccess.ts')
  assert.match(src, /export function canManagePlatformMailSettings/)
  assert.match(src, /isFabricatedMasterToken/)
  assert.match(src, /rol === 'superadmin'/)
  assert.match(src, /sessionIsSuperAdmin/)
})

test('GET/PUT /auth/mail-settings rechazan no-superadmin con 403', async () => {
  const controller = await readSrc('server/controllers/authMailSettings.controller.js')
  assert.match(controller, /isSuperAdminUser\(session\.user\)/)
  assert.match(controller, /rol !== 'superadmin'/)
  assert.match(controller, /status\(403\)/)
  assert.match(controller, /Solo el superadministrador puede ver la configuración de correo/)
  assert.match(controller, /Solo el superadministrador puede editar la configuración de correo/)
  const routes = await readSrc('server/routes/auth.routes.js')
  assert.match(routes, /router\.get\('\/auth\/mail-settings',\s*getMailSettings\)/)
  assert.match(routes, /router\.put\('\/auth\/mail-settings',\s*updateMailSettings\)/)
})
