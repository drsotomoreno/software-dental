/**
 * Regresión: registro cifrado ilegible no debe tumbar la carga de agenda.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { webcrypto } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '../..')

// tweetnacl / dexie-encrypted esperan Web Crypto en algunos paths; Node 20+ lo trae.
if (!globalThis.crypto) {
  globalThis.crypto = webcrypto
}

describe('tolerantDexieEncryption', () => {
  it('decryptWithNaclTolerant no lanza ante ciphertext ilegible', async () => {
    const {
      decryptWithNaclTolerant,
      encryptWithNacl,
      MHD_DECRYPT_FAILED,
      isDecryptFailedStub,
    } = await import('./tolerantDexieEncryption.ts')

    const keyA = Uint8Array.from({ length: 32 }, (_, i) => i + 1)
    const keyB = Uint8Array.from({ length: 32 }, (_, i) => 200 - i)
    const encrypted = encryptWithNacl(keyA, { firstName: 'Ana', phone: '300' })

    const stub = decryptWithNaclTolerant(keyB, encrypted)
    assert.equal(stub[MHD_DECRYPT_FAILED], true)
    assert.equal(isDecryptFailedStub(stub), true)

    const ok = decryptWithNaclTolerant(keyA, encrypted)
    assert.equal(isDecryptFailedStub(ok), false)
    assert.equal(ok.firstName, 'Ana')
  })

  it('filterAndQuarantineDecryptFailures deja pasar filas válidas y aísla stubs', async () => {
    const {
      filterAndQuarantineDecryptFailures,
      MHD_DECRYPT_FAILED,
    } = await import('./tolerantDexieEncryption.ts')

    const deleted = []
    const fakeDb = {
      table(name) {
        assert.equal(name, 'patients')
        return {
          async delete(id) {
            deleted.push(id)
          },
        }
      },
    }

    const rows = [
      { id: 1, firstName: 'Ok', lastName: 'Paciente' },
      { id: 2, [MHD_DECRYPT_FAILED]: true, lastName: 'X' },
      { id: 3, firstName: 'Otra', lastName: 'Valida' },
    ]

    const usable = filterAndQuarantineDecryptFailures(fakeDb, 'patients', rows)
    assert.deepEqual(
      usable.map((r) => r.id),
      [1, 3],
    )

    // La cuarentena es async; esperar un tick.
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(deleted, [2])
  })

  it('database.ts usa middleware tolerante (no applyEncryptionMiddleware crudo)', () => {
    const src = readFileSync(join(here, 'database.ts'), 'utf8')
    assert.match(src, /applyTolerantEncryptionMiddleware/)
    assert.doesNotMatch(src, /applyEncryptionMiddleware\(/)
    assert.match(src, /appointments \/ scheduleColumns \/ scheduleBlocks\) NO se cifra/)
    assert.doesNotMatch(src, /from 'dexie-encrypted'/)
  })

  it('usePatientsList filtra stubs indescifrables', () => {
    const src = readFileSync(join(root, 'src/hooks/usePatientsList.ts'), 'utf8')
    assert.match(src, /filterAndQuarantineDecryptFailures/)
  })

  it('GlobalErrorBoundary no purga IndexedDB ante error de decrypt', () => {
    const src = readFileSync(
      join(root, 'src/components/common/GlobalErrorBoundary.tsx'),
      'utf8',
    )
    assert.match(src, /isDexieDecryptError/)
    assert.match(src, /reload sin purga/)
  })
})
