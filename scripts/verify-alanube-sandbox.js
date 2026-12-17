#!/usr/bin/env node
/**
 * Verificación de conectividad Sandbox Alanube Colombia (e-provider COL v1).
 * Lee ALANUBE_BASE_URL + ALANUBE_RESELLER_TOKEN desde .env.
 * Nunca imprime el JWT completo (solo enmascarado).
 *
 * Uso: node scripts/verify-alanube-sandbox.js
 *      npm run alanube:sandbox
 */

import 'dotenv/config'

const DEFAULT_SANDBOX_BASE = 'https://sandbox-api.alegra.com/e-provider/col/v1'

function env(name) {
  const value = process.env[name]
  return typeof value === 'string' ? value.trim() : ''
}

/** Evita https://https://..., espacios y slash final. */
export function normalizeAlanubeBaseUrl(raw) {
  let url = String(raw || '').trim()
  if (!url) return DEFAULT_SANDBOX_BASE

  // Pegados accidentales: https://https://host...
  while (/^https?:\/\/https?:\/\//i.test(url)) {
    url = url.replace(/^https?:\/\//i, '')
  }
  if (!/^https?:\/\//i.test(url)) {
    url = `https://${url.replace(/^\/+/, '')}`
  }
  return url.replace(/\/+$/, '')
}

export function maskToken(token) {
  const t = String(token || '')
  if (!t) return '(vacío)'
  if (t.length <= 12) return `${t.slice(0, 2)}…(${t.length} chars)`
  return `${t.slice(0, 6)}…${t.slice(-4)} (${t.length} chars)`
}

function decodeJwtHeaderAlg(token) {
  try {
    const [headerB64] = String(token).split('.')
    if (!headerB64) return null
    const json = Buffer.from(headerB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(
      'utf8',
    )
    const header = JSON.parse(json)
    return typeof header?.alg === 'string' ? header.alg : null
  } catch {
    return null
  }
}

async function main() {
  const baseUrl = normalizeAlanubeBaseUrl(env('ALANUBE_BASE_URL') || DEFAULT_SANDBOX_BASE)
  const token = env('ALANUBE_RESELLER_TOKEN')
  const alanubeEnv = env('ALANUBE_ENV') || 'sandbox'

  console.log('Alanube Colombia — verify sandbox')
  console.log(`  ALANUBE_ENV      = ${alanubeEnv}`)
  console.log(`  ALANUBE_BASE_URL = ${baseUrl}`)
  console.log(`  TOKEN            = ${maskToken(token)}`)

  if (!token) {
    console.error('\nFalta ALANUBE_RESELLER_TOKEN en .env')
    console.error('Pégalo en la raíz del proyecto:')
    console.error('  archivo: .env')
    console.error('  línea sugerida: ALANUBE_RESELLER_TOKEN=<tu_jwt_sandbox>')
    process.exit(1)
  }

  const alg = decodeJwtHeaderAlg(token)
  if (alg) {
    console.log(`  JWT alg          = ${alg}`)
  } else {
    console.log('  JWT alg          = (no decodificable / no es JWT)')
  }

  const url = `${baseUrl}/companies?limit=1`
  console.log(`\nGET ${url}`)

  let response
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    })
  } catch (err) {
    console.error(`\nError de red: ${err?.message || err}`)
    process.exit(1)
  }

  const text = await response.text()
  let body
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }

  console.log(`HTTP ${response.status} ${response.statusText}`)

  if (response.ok) {
    const count = Array.isArray(body)
      ? body.length
      : Array.isArray(body?.companies)
        ? body.companies.length
        : Array.isArray(body?.data)
          ? body.data.length
          : body && typeof body === 'object'
            ? Object.keys(body).length
            : 0
    console.log('Autenticación OK (Bearer JWT aceptado por Sandbox).')
    console.log(`Resumen respuesta: tipo=${Array.isArray(body) ? 'array' : typeof body}, items≈${count}`)
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const keys = Object.keys(body).slice(0, 12)
      console.log(`Keys top-level: ${keys.join(', ') || '(ninguna)'}`)
    }
    process.exit(0)
  }

  console.error('Autenticación o solicitud fallida.')
  if (Array.isArray(body)) {
    for (const err of body.slice(0, 5)) {
      console.error(`  [${err?.code || '?'}] ${err?.message || JSON.stringify(err)}`)
    }
  } else if (body && typeof body === 'object') {
    console.error(`  ${JSON.stringify(body).slice(0, 500)}`)
  } else if (typeof body === 'string' && body) {
    console.error(`  ${body.slice(0, 500)}`)
  }
  process.exit(1)
}

main()
