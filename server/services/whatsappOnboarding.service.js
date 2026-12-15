/**
 * Bienvenida WhatsApp (Meta Cloud API) para usuarios recién registrados SIN plan pago.
 *
 * ÁMBITO EXCLUSIVO SUPERADMIN / PLATAFORMA
 * ----------------------------------------
 * Este flujo es captación de la administración de plataforma (cuenta maestra
 * superadmin), NO una función de clínica:
 * - Usa la línea/plantilla Meta de plataforma (`WHATSAPP_PHONE_NUMBER_ID` /
 *   `WHATSAPP_ACCESS_TOKEN` / WABA de plataforma).
 * - NO consume `reminders_balance` ni `chatbot_sessions_balance` de ninguna clínica.
 * - NO altera la lógica de clínicas con suscripción paga, el chatbot clínico,
 *   Evolution ni los enlaces manuales wa.me de la historia clínica.
 *
 * Idempotencia: campo `onboarding_whatsapp_sent_at` en subscription-auth store
 * (una sola vez por registro).
 *
 * Disparo: `POST /auth/register/complete` → `voidSendUnpaidOnboardingWhatsappInBackground`.
 * Plantilla: WHATSAPP_ONBOARDING_TEMPLATE (default bienvenida_registro),
 * idioma: WHATSAPP_ONBOARDING_LANGUAGE (es).
 */
import { hasActivePaidSubscription } from '../../shared/whatsappPackages.js'
import {
  claimOnboardingWhatsappSent,
  releaseOnboardingWhatsappSent,
} from './subscriptionAuthStore.js'
import {
  getPlatformSendMode,
  isValidWhatsappRecipient,
  normalizeMetaRecipient,
  resolveSendMode,
  sendTemplateMessage,
} from './metaWhatsappClient.js'

const LOG = '[WhatsAppOnboarding]'

export function resolveOnboardingTemplateConfig(env = process.env) {
  const templateName = String(
    env.WHATSAPP_ONBOARDING_TEMPLATE || env.WHATSAPP_ONBOARDING_TEMPLATE_NAME || 'bienvenida_registro',
  )
    .trim()
    .toLowerCase()
  const languageCode = String(env.WHATSAPP_ONBOARDING_LANGUAGE || 'es')
    .trim()
    .toLowerCase() || 'es'
  const enabledRaw = String(env.WHATSAPP_ONBOARDING_ENABLED ?? 'true')
    .trim()
    .toLowerCase()
  const enabled = enabledRaw !== '0' && enabledRaw !== 'false' && enabledRaw !== 'off'
  return { templateName, languageCode, enabled }
}

/**
 * Gate puro (plataforma/superadmin): ¿corresponde enviar onboarding de captación?
 * Solo cuentas sin suscripción paga activa y sin `onboarding_whatsapp_sent_at`.
 * @param {object|null|undefined} user
 */
export function shouldSendUnpaidOnboardingWhatsapp(user) {
  if (!user || typeof user !== 'object') {
    return { ok: false, code: 'NO_USER' }
  }
  if (hasActivePaidSubscription(user)) {
    return { ok: false, code: 'PAID_SUBSCRIPTION' }
  }
  if (user.onboarding_whatsapp_sent_at) {
    return { ok: false, code: 'ALREADY_SENT' }
  }
  const phone = normalizeMetaRecipient(user.phone_number || user.phone || '')
  if (!isValidWhatsappRecipient(phone)) {
    return { ok: false, code: 'INVALID_PHONE' }
  }
  return { ok: true, phone }
}

function buildOnboardingComponents(user) {
  const name =
    String(user?.nombre || user?.firstName || '').trim() || 'Doctor(a)'
  // Contrato HSM típico: {{1}} = nombre. Si la plantilla no tiene variables, Meta ignora body vacío.
  return [
    {
      type: 'body',
      parameters: [{ type: 'text', text: name.slice(0, 1024) }],
    },
  ]
}

/**
 * Envía plantilla de bienvenida por la línea Meta de PLATAFORMA (superadmin).
 * No debita saldos de clínica; no usa credenciales propias del tenant.
 *
 * @param {object} user cuenta recién creada (o sanitizeUser)
 * @param {{
 *   fetch?: typeof fetch,
 *   credentials?: object,
 *   env?: NodeJS.ProcessEnv,
 *   claim?: typeof claimOnboardingWhatsappSent,
 *   release?: typeof releaseOnboardingWhatsappSent,
 *   sendTemplate?: typeof sendTemplateMessage,
 * }} [deps]
 */
export async function sendUnpaidRegistrationOnboardingWhatsapp(user, deps = {}) {
  const env = deps.env || process.env
  const cfg = resolveOnboardingTemplateConfig(env)
  if (!cfg.enabled) {
    return { ok: false, skipped: true, code: 'ONBOARDING_DISABLED' }
  }
  if (!cfg.templateName) {
    return { ok: false, skipped: true, code: 'TEMPLATE_NOT_CONFIGURED' }
  }

  const gate = shouldSendUnpaidOnboardingWhatsapp(user)
  if (!gate.ok) {
    return { ok: false, skipped: true, code: gate.code }
  }

  const userId = String(user.id || '').trim()
  if (!userId) {
    return { ok: false, skipped: true, code: 'NO_USER_ID' }
  }

  const claimFn = deps.claim || claimOnboardingWhatsappSent
  const releaseFn = deps.release || releaseOnboardingWhatsappSent
  const sendFn = deps.sendTemplate || sendTemplateMessage

  const claimed = await claimFn(userId)
  if (!claimed.ok) {
    return { ok: false, skipped: true, code: claimed.code }
  }

  const platformMode = getPlatformSendMode()
  const credentials =
    deps.credentials ||
    platformMode ||
    resolveSendMode(null)

  try {
    const sent = await sendFn(
      {
        clinicId: String(user.clinicId || user.id || 'platform-onboarding'),
        toPhone: gate.phone,
        templateName: cfg.templateName,
        languageCode: cfg.languageCode,
        components: buildOnboardingComponents(claimed.user || user),
      },
      {
        fetch: deps.fetch || globalThis.fetch,
        credentials,
      },
    )

    if (sent?.dryRun === true && sent?.ok) {
      console.info(LOG, 'DRY_RUN onboarding', {
        userId,
        templateName: cfg.templateName,
        reason: sent.reason || credentials?.reason || null,
      })
      return {
        ok: true,
        dryRun: true,
        skipped: false,
        messageId: sent.messageId || null,
        templateName: cfg.templateName,
        phone: gate.phone,
      }
    }

    const wamid = String(sent?.messageId || '').trim()
    if (!sent?.ok || !wamid || wamid.startsWith('dryrun-')) {
      await releaseFn(userId).catch(() => undefined)
      console.warn(LOG, 'Meta rechazó onboarding; claim liberado', {
        userId,
        status: sent?.status,
        code: sent?.code,
        error: sent?.error,
      })
      return {
        ok: false,
        skipped: false,
        code: 'SEND_FAILED',
        error: sent?.error || 'Meta rechazó el envío de onboarding.',
      }
    }

    console.info(LOG, 'Onboarding enviado', {
      userId,
      templateName: cfg.templateName,
      messageId: wamid,
      source: sent.source || credentials?.source || null,
    })
    return {
      ok: true,
      dryRun: false,
      skipped: false,
      messageId: wamid,
      templateName: cfg.templateName,
      phone: gate.phone,
      source: sent.source || null,
    }
  } catch (error) {
    await releaseFn(userId).catch(() => undefined)
    console.error(
      LOG,
      'Error enviando onboarding:',
      error instanceof Error ? error.message : error,
    )
    return {
      ok: false,
      skipped: false,
      code: 'SEND_ERROR',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Fire-and-forget de captación plataforma/superadmin.
 * No bloquea el alta si Meta falla; no toca balances de clínica.
 */
export function voidSendUnpaidOnboardingWhatsappInBackground(user, deps = {}) {
  void sendUnpaidRegistrationOnboardingWhatsapp(user, deps).catch((error) => {
    console.error(
      LOG,
      'Background onboarding falló:',
      error instanceof Error ? error.message : error,
    )
  })
}
