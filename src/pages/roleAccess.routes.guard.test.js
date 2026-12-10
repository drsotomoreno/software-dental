/**
 * Rutas privilegiadas: WhatsApp y admin/usuarios solo con PermissionRoute.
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

test('ClinicalApp protege whatsapp-chatbot con whatsapp.manage', async () => {
  const src = await readSrc('src/ClinicalApp.tsx')
  assert.match(
    src,
    /<Route element=\{<PermissionRoute permission="whatsapp\.manage" \/>\}>\s*<Route path="whatsapp-chatbot"/,
  )
})

test('ClinicalApp protege admin/usuarios con users.manage', async () => {
  const src = await readSrc('src/ClinicalApp.tsx')
  assert.match(
    src,
    /PermissionRoute permission="users\.manage"[\s\S]*?admin\/usuarios/,
  )
})

test('HomePage exige whatsapp.manage en accesos del dashboard', async () => {
  const src = await readSrc('src/pages/HomePage.tsx')
  const whatsappBlock = src.slice(
    src.indexOf("title: 'WhatsApp y Chatbot'"),
    src.indexOf('function actionVisible'),
  )
  assert.match(whatsappBlock, /permission:\s*'whatsapp\.manage'/)
  assert.equal(
    (whatsappBlock.match(/permission:\s*'whatsapp\.manage'/g) || []).length >= 4,
    true,
  )
})

test('normalizeRole del front ya no tiene fallback default a odontologo', async () => {
  const src = await readSrc('src/utils/permissions.ts')
  assert.match(src, /normalizeCanonicalRole/)
  assert.doesNotMatch(src, /default:\s*\n\s*return 'odontologo'/)
})
