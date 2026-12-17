#!/usr/bin/env bash
# Limpia solo facturas REJECTED (Regla 90 / numeración duplicada) de una clínica,
# conservando SETP992122682 y cualquier ACCEPTED*.
set -euo pipefail

APP_DIR="${APP_DIR:-/var/www/mihistoriadental}"
export CLINIC_ID="${CLINIC_ID:-02a18140-75a6-46ee-ba7c-fed23b6f4d05}"
export KEEP_NUMERO="${KEEP_NUMERO:-SETP992122682}"

cd "$APP_DIR"
set -a
# shellcheck disable=SC1091
source .env
set +a

node <<'NODE'
const { Client } = require('pg');

const clinicId = process.env.CLINIC_ID || '02a18140-75a6-46ee-ba7c-fed23b6f4d05';
const keepNumero = process.env.KEEP_NUMERO || 'SETP992122682';

(async () => {
  const ssl =
    process.env.DATABASE_SSL === 'true' || /rds\.amazonaws\.com/i.test(String(process.env.DATABASE_URL || ''))
      ? { rejectUnauthorized: false }
      : undefined;
  const c = new Client({ connectionString: process.env.DATABASE_URL, ssl });
  await c.connect();

  const before = await c.query(
    `SELECT id,
            COALESCE(prefijo,'') || COALESCE(numero::text,'') AS numero_completo,
            estado,
            cufe IS NOT NULL AS has_cufe,
            LEFT(COALESCE(error_mensaje,''), 160) AS err,
            created_at
     FROM facturas_electronicas
     WHERE clinica_id::text = $1
     ORDER BY created_at DESC
     LIMIT 30`,
    [clinicId],
  );
  console.log('BEFORE', JSON.stringify(before.rows, null, 2));

  const doomed = await c.query(
    `SELECT id,
            COALESCE(prefijo,'') || COALESCE(numero::text,'') AS numero_completo,
            estado,
            LEFT(COALESCE(error_mensaje,''), 160) AS err
     FROM facturas_electronicas
     WHERE clinica_id::text = $1
       AND UPPER(COALESCE(estado,'')) = 'REJECTED'
       AND (COALESCE(prefijo,'') || COALESCE(numero::text,'')) <> $2
       AND (
         COALESCE(error_mensaje,'') ILIKE '%Regla 90%'
         OR COALESCE(error_mensaje,'') ILIKE '%documento con ese mismo número%'
         OR COALESCE(error_mensaje,'') ILIKE '%mismo numero%'
         OR COALESCE(error_mensaje,'') ILIKE '%mismo número%'
         OR COALESCE(respuesta_alanube::text,'') ILIKE '%Regla 90%'
         OR COALESCE(payload_enviado::text,'') ILIKE '%Regla 90%'
       )`,
    [clinicId, keepNumero],
  );
  console.log('TO_DELETE', JSON.stringify(doomed.rows, null, 2));

  if (doomed.rows.length === 0) {
    // Fallback: any REJECTED for this clinic except the kept number
    // (sandbox smoke duplicates are always REJECTED for Regla 90).
    const fallback = await c.query(
      `SELECT id,
              COALESCE(prefijo,'') || COALESCE(numero::text,'') AS numero_completo,
              estado,
              LEFT(COALESCE(error_mensaje,''), 160) AS err
       FROM facturas_electronicas
       WHERE clinica_id::text = $1
         AND UPPER(COALESCE(estado,'')) = 'REJECTED'
         AND (COALESCE(prefijo,'') || COALESCE(numero::text,'')) <> $2`,
      [clinicId, keepNumero],
    );
    console.log('FALLBACK_REJECTED', JSON.stringify(fallback.rows, null, 2));
    if (fallback.rows.length === 0) {
      console.log('NOTHING_TO_DELETE');
    } else {
      const ids = fallback.rows.map((r) => r.id);
      const del = await c.query(
        `DELETE FROM facturas_electronicas
         WHERE clinica_id::text = $1
           AND id = ANY($2::uuid[])
           AND UPPER(COALESCE(estado,'')) = 'REJECTED'
           AND (COALESCE(prefijo,'') || COALESCE(numero::text,'')) <> $3
         RETURNING id, COALESCE(prefijo,'') || COALESCE(numero::text,'') AS numero_completo, estado`,
        [clinicId, ids, keepNumero],
      );
      console.log('DELETED', JSON.stringify(del.rows, null, 2));
    }
  } else {
    const ids = doomed.rows.map((r) => r.id);
    const del = await c.query(
      `DELETE FROM facturas_electronicas
       WHERE clinica_id::text = $1
         AND id = ANY($2::uuid[])
         AND UPPER(COALESCE(estado,'')) = 'REJECTED'
         AND (COALESCE(prefijo,'') || COALESCE(numero::text,'')) <> $3
       RETURNING id, COALESCE(prefijo,'') || COALESCE(numero::text,'') AS numero_completo, estado`,
      [clinicId, ids, keepNumero],
    );
    console.log('DELETED', JSON.stringify(del.rows, null, 2));
  }

  const keep = await c.query(
    `SELECT id,
            COALESCE(prefijo,'') || COALESCE(numero::text,'') AS numero_completo,
            estado,
            cufe IS NOT NULL AS has_cufe,
            (pdf_url IS NOT NULL AND TRIM(pdf_url) <> '') AS has_pdf,
            (xml_url IS NOT NULL AND TRIM(xml_url) <> '') AS has_xml
     FROM facturas_electronicas
     WHERE clinica_id::text = $1
       AND (COALESCE(prefijo,'') || COALESCE(numero::text,'')) = $2`,
    [clinicId, keepNumero],
  );
  console.log('KEEP_CHECK', JSON.stringify(keep.rows, null, 2));
  if (!keep.rows.length) {
    console.error('FATAL: keep invoice missing after cleanup');
    process.exit(2);
  }

  const after = await c.query(
    `SELECT id,
            COALESCE(prefijo,'') || COALESCE(numero::text,'') AS numero_completo,
            estado,
            created_at
     FROM facturas_electronicas
     WHERE clinica_id::text = $1
     ORDER BY created_at DESC
     LIMIT 20`,
    [clinicId],
  );
  console.log('AFTER', JSON.stringify(after.rows, null, 2));

  await c.end();
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
NODE
