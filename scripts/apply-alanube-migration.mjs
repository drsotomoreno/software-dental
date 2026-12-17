#!/usr/bin/env node
/**
 * Aplica de forma idempotente 20261217120000_alanube_colombia_fe.sql
 * y verifica tablas / UNIQUE (clinica_id, prefijo, numero).
 *
 * Uso: node scripts/apply-alanube-migration.mjs
 */
import 'dotenv/config'
import { ensureAlanubeSchema } from '../server/services/alanubeService.js'
import { withPgClientInteractive } from '../server/services/durableStore.js'
import { DATABASE_URL } from '../server/config.js'

function redact(url) {
  try {
    const u = new URL(url)
    if (u.password) u.password = '***'
    return u.toString()
  } catch {
    return '(sin URL)'
  }
}

async function main() {
  console.log(`DATABASE_URL=${redact(DATABASE_URL)}`)
  await ensureAlanubeSchema()

  const report = await withPgClientInteractive(async (client) => {
    const tables = await client.query(`
      SELECT table_name
        FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name IN ('clinica_alanube_config', 'facturas_electronicas')
       ORDER BY table_name
    `)
    const unique = await client.query(`
      SELECT c.conname
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
       WHERE t.relname = 'facturas_electronicas'
         AND c.contype = 'u'
         AND c.conname = 'facturas_electronicas_clinica_prefijo_numero_key'
    `)
    const indexes = await client.query(`
      SELECT indexname
        FROM pg_indexes
       WHERE tablename = 'facturas_electronicas'
         AND indexname IN (
           'idx_facturas_electronicas_clinica_id',
           'idx_facturas_electronicas_paciente_id',
           'idx_facturas_electronicas_estado'
         )
       ORDER BY indexname
    `)
    return {
      tables: tables.rows.map((r) => r.table_name),
      uniqueConstraint: unique.rows[0]?.conname || null,
      indexes: indexes.rows.map((r) => r.indexname),
    }
  })

  console.log('tables=', report.tables.join(', ') || '(ninguna)')
  console.log('unique(clinica_id,prefijo,numero)=', report.uniqueConstraint || '(faltante)')
  console.log('indexes=', report.indexes.join(', ') || '(ninguno)')

  const ok =
    report.tables.includes('clinica_alanube_config') &&
    report.tables.includes('facturas_electronicas') &&
    report.uniqueConstraint === 'facturas_electronicas_clinica_prefijo_numero_key'

  if (!ok) {
    console.error('Migración incompleta.')
    process.exit(1)
  }
  console.log('Migración Alanube OK (idempotente).')
}

main().catch((err) => {
  console.error(err?.message || err)
  process.exit(1)
})
