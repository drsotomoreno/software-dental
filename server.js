/**
 * Servidor unificado: API RIPS + interfaz web
 * Ejecutar: npm run server  →  http://localhost:3000
 */
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import cors from 'cors'
import { config, DATABASE_URL } from './server/config.js'
import { errorHandler } from './server/middleware/errorHandler.js'
import healthRoutes from './server/routes/health.routes.js'
import ripsRoutes from './server/routes/rips.routes.js'
import invoicesRoutes from './server/routes/invoices.routes.js'
import authRoutes from './server/routes/auth.routes.js'
import clinicalSyncRoutes from './server/routes/clinicalSync.routes.js'
import patientChartRoutes from './server/routes/patientChart.routes.js'
import emrV2Routes from './server/routes/emrV2.routes.js'
import googleDriveRoutes from './server/routes/googleDrive.routes.js'
import kioskRoutes from './server/routes/kiosk.routes.js'
import superadminRoutes from './server/routes/superadmin.routes.js'
import colaboradoresRouter from './server/routes/colaboradores.js'
import whatsappRoutes from './server/routes/whatsapp.routes.js'
import whatsappWebhookRoutes from './server/routes/whatsappWebhook.routes.js'
import alanubeRoutes from './server/routes/alanubeRoutes.js'
import { attachKioskSocket } from './server/socket/kioskSocket.js'
import { startWhatsappRemindersCron } from './server/jobs/whatsappRemindersJob.js'
import { ensureEmrV2Schema } from './server/services/emrV2Store.js'
import { getLocalLanIPv4, isPrivateLanOrigin } from './server/utils/localLanAddress.js'
import { mailTransportLabel } from './server/services/mailer.js'
import { ensureSuperAdmin } from './server/services/subscriptionAuthStore.js'
import { startMonthlyRipsCron } from './server/jobs/monthlyRipsCron.js'
import { startClinicalDataIndexer } from './server/services/clinicalDataIndexer.service.js'
import { startRecurringBillingCron } from './server/services/recurringBilling.service.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = express()

process.on('unhandledRejection', (reason) => {
  console.error(
    '[RIPS API] Promesa rechazada; el proceso sigue en línea:',
    reason instanceof Error ? reason.stack || reason.message : reason,
  )
})
process.on('uncaughtException', (error) => {
  console.error(
    '[RIPS API] Excepción no capturada; el proceso sigue en línea:',
    error instanceof Error ? error.stack || error.message : error,
  )
})

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true)
      const allowed =
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ||
        isPrivateLanOrigin(origin) ||
        origin === config.corsOrigin ||
        /^https:\/\/([a-z0-9-]+\.)?mihistoriadental\.com$/.test(origin)
      callback(null, allowed)
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Accept',
      'X-Client-Email',
      'X-Client-User-Id',
      'X-Client-Document',
      'X-Clinic-Id',
    ],
  }),
)

const distDir = path.join(__dirname, 'dist')
const distIndex = path.join(distDir, 'index.html')
const hasFrontendBuild = existsSync(distIndex)
const isProduction = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true'

export { config, DATABASE_URL }

function isSpaNavigation(req) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false
  const pathName = String(req.path || '')
  if (pathName.startsWith('/api') || pathName.startsWith('/socket.io')) return false
  // Assets con extensión (js/css/img) los sirve express.static.
  if (/\.[a-zA-Z0-9]{2,8}$/.test(pathName)) return false
  return true
}

function sendSpaIndex(_req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')
  res.sendFile(distIndex, (error) => {
    if (error && !res.headersSent) {
      res.status(500).type('text/plain').send('Frontend no disponible (dist/index.html).')
    }
  })
}

/**
 * HTML de navegación (F5 en /pacientes/:id) ANTES de parsers/API/Postgres.
 * Evita 504 de Nginx si RDS o el sync de 72MB saturan el event loop.
 */
if (isProduction && hasFrontendBuild) {
  app.use((req, res, next) => {
    if (!isSpaNavigation(req)) return next()
    return sendSpaIndex(req, res)
  })
}

/** Sync solo metadatos (sin Base64); Drive usa multer disco + stream. */
app.use(express.json({ limit: '8mb' }))
app.use(express.urlencoded({ extended: true, limit: '8mb' }))

app.use('/api/health', healthRoutes)
app.use('/api/rips', ripsRoutes)
app.use('/api/invoices', invoicesRoutes)
app.use('/api/sync', clinicalSyncRoutes)
app.use('/api/patients', patientChartRoutes)
app.use('/api/v2', emrV2Routes)
app.use('/api/integrations/google-drive', googleDriveRoutes)
app.use('/api/drive', googleDriveRoutes)
app.use('/api/v1/kiosk', kioskRoutes)
app.use('/api/superadmin', superadminRoutes)
app.use('/api/whatsapp', whatsappRoutes)
app.use('/api/webhooks/whatsapp', whatsappWebhookRoutes)
app.use('/api/alanube', alanubeRoutes)
app.use('/api', authRoutes)
app.use('/api', colaboradoresRouter)

function mountStaticFrontend() {
  app.use(
    express.static(distDir, {
      setHeaders(res, filePath) {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')
        }
      },
    }),
  )
  // Fallback SPA (por si el middleware temprano no aplicó).
  app.get(/^(?!\/api(?:\/|$)|\/socket\.io(?:\/|$)).*/, (req, res, next) => {
    if (!isSpaNavigation(req)) return next()
    return sendSpaIndex(req, res)
  })
}

if (isProduction) {
  if (!hasFrontendBuild) {
    console.error(
      '[RIPS API] Falta dist/index.html. En Render el Build Command debe ser: npm run build',
    )
  }
  mountStaticFrontend()
}

app.use(errorHandler)

async function mountViteDev() {
  try {
    const { readFileSync } = await import('node:fs')
    const { createServer: createViteServer } = await import('vite')
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    })
    app.use(vite.middlewares)
    app.use(async (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next()
      if (req.path.startsWith('/api')) return next()
      try {
        const template = readFileSync(path.join(__dirname, 'index.html'), 'utf-8')
        const html = await vite.transformIndexHtml(req.originalUrl, template)
        res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(html)
      } catch (error) {
        next(error)
      }
    })
    app.use(errorHandler)
    console.log('[RIPS API] Frontend de desarrollo: Vite (no se usa dist/ hasta NODE_ENV=production).')
  } catch (error) {
    if (hasFrontendBuild) {
      console.warn(
        '[RIPS API] Vite no arrancó; se sirve dist/ (puede estar desactualizado).',
        error?.message ?? error,
      )
      mountStaticFrontend()
      app.use(errorHandler)
    } else {
      console.error(
        '[RIPS API] No se encontró dist/index.html ni Vite. Ejecuta "npm run build" o "npm run dev".',
        error?.message ?? error,
      )
    }
  }
}

if (!isProduction) {
  void mountViteDev()
}

async function bootAfterListen() {
  try {
    await ensureSuperAdmin()
  } catch (error) {
    console.error(
      '[Auth] SuperAdmin no quedó listo; el servidor sigue en línea:',
      error instanceof Error ? error.message : error,
    )
  }
  void ensureEmrV2Schema()
    .then(() => {
      console.log('[EMR v2] Esquema ACID + assets verificado en PostgreSQL')
    })
    .catch((error) => {
      console.warn(
        '[EMR v2] Schema aún no aplicado (RDS puede estar offline):',
        error instanceof Error ? error.message : error,
      )
    })
  void mailTransportLabel()
    .then((label) => {
      console.log(`[Auth] Correo transaccional: ${label} (${config.appPublicUrl})`)
    })
    .catch((error) => {
      console.error(
        '[Auth] No se pudo describir el correo:',
        error instanceof Error ? error.message : error,
      )
    })
  void startMonthlyRipsCron().catch((error) => {
    console.error(
      '[RIPS mensual] No se pudo armar el cron:',
      error instanceof Error ? error.message : error,
    )
  })
  void startRecurringBillingCron().catch((error) => {
    console.error(
      '[RecurringBilling] No se pudo armar el cron diario:',
      error instanceof Error ? error.message : error,
    )
  })
  void startWhatsappRemindersCron().catch((error) => {
    console.error(
      '[WhatsAppReminders] No se pudo armar el cron:',
      error instanceof Error ? error.message : error,
    )
  })
  try {
    startClinicalDataIndexer()
  } catch (error) {
    console.error(
      '[Indexer] No se pudo registrar el listener CQRS (el sync sigue operativo):',
      error instanceof Error ? error.message : error,
    )
  }
}

// Abrir el puerto antes de PostgreSQL. Si la base no responde, Render
// igual tiene un proceso escuchando y deja de devolver 502.
const port = Number(process.env.PORT) || config.port || 3000
const httpServer = createServer(app)
attachKioskSocket(httpServer)

httpServer.listen(port, '0.0.0.0', () => {
  console.log(`[RIPS API] App y API en http://0.0.0.0:${port}`)
  const lanIp = getLocalLanIPv4()
  if (lanIp) {
    console.log(
      `[Kiosco] Tableta en http://192.168.80.35:${port}/kiosco/… (IP detectada ${lanIp}). Pulse «Tableta» para el QR de 12 horas.`,
    )
  }
  console.log(`[config] DATABASE_URL=${DATABASE_URL.replace(/:([^:@/]+)@/, ':***@')}`)
  console.log(`[Auth] SuperAdmin exento: ${config.superAdmin.email}`)
  console.log(
    `[RIPS API] Modo MinSalud: ${config.minsalud.sandbox ? 'SANDBOX (local)' : 'PRODUCCIÓN'}`,
  )
  void bootAfterListen()
})

httpServer.keepAliveTimeout = 120_000
httpServer.headersTimeout = 125_000
httpServer.timeout = 5 * 60 * 1000
httpServer.requestTimeout = 5 * 60 * 1000
