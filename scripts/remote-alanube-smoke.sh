#!/usr/bin/env bash
# Ejecutar EN EC2. No reinicia PM2 ni hace git pull.
set -euo pipefail
APP=/var/www/mihistoriadental
cp /tmp/alanubeService.js "$APP/server/services/alanubeService.js"
cp /tmp/alanube-sandbox-smoke.mjs "$APP/scripts/alanube-sandbox-smoke.mjs"
umask 077
TMPENV=/tmp/alanube-smoke.env
: "${ALANUBE_RESELLER_TOKEN:?missing token}"
{
  echo 'ALANUBE_ENV=sandbox'
  echo 'ALANUBE_BASE_URL=https://sandbox-api.alegra.com/e-provider/col/v1'
  printf 'ALANUBE_RESELLER_TOKEN=%s\n' "$ALANUBE_RESELLER_TOKEN"
} > "$TMPENV"
cd "$APP"
set -a
# shellcheck disable=SC1091
. ./.env
# shellcheck disable=SC1091
. "$TMPENV"
set +a
echo "TOKEN_PRESENT=$([ -n "${ALANUBE_RESELLER_TOKEN:-}" ] && echo yes || echo no)"
echo "DB_PRESENT=$([ -n "${DATABASE_URL:-}" ] && echo yes || echo no)"
node scripts/alanube-sandbox-smoke.mjs
code=$?
rm -f "$TMPENV" /tmp/alanubeService.js /tmp/alanube-sandbox-smoke.mjs /tmp/remote-alanube-smoke.sh
exit "$code"
