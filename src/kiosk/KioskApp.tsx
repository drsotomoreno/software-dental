/**
 * Tableta esclava — Modo Kiosco.
 * Seguridad: cero importaciones de @/db/*, Dexie.js o Auth clínico.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import SignaturePad, { type SignaturePadHandle } from './SignaturePad'
import KioskIntake, { type KioskIntakeFormValues } from './KioskIntake'
import {
  connectKioskSocket,
  emitKioskCancelled,
  onKioskTrigger,
  submitKioskSignature,
  type KioskSocket,
} from './kioskSocketClient'
import type {
  KioskConsentQueueItem,
  KioskScreenState,
  KioskTriggerEvent,
  KioskTriggerPayload,
} from './kioskTypes'
import { useKioskWakeLock } from './useKioskWakeLock'
import { MIN_SIGNATURE_STROKES } from '@/types/signature'
import { normalizeBirthDate, splitFullName } from '../../shared/patientIdentity.js'

const SUCCESS_HOLD_MS = 3000
/** Sin interacción tras recibir una acción → alerta «¿Sigue ahí?» */
const INACTIVITY_MS = 5 * 60 * 1000
/** Si no responde la alerta, cancela y vuelve a IDLE. */
const STILL_THERE_GRACE_MS = 60 * 1000

function screenForAction(actionType: string): KioskScreenState {
  if (actionType === 'INTAKE') return 'SHOW_INTAKE'
  if (actionType === 'EVOLUTION') return 'SHOW_EVOLUTION'
  if (actionType === 'CONSENT') return 'SHOW_CONSENT'
  if (actionType === 'PLAN') return 'SHOW_PLAN'
  return 'IDLE'
}

function isActiveFormScreen(screen: KioskScreenState) {
  return (
    screen === 'SHOW_INTAKE' ||
    screen === 'SHOW_EVOLUTION' ||
    screen === 'SHOW_CONSENT' ||
    screen === 'SHOW_PLAN'
  )
}

function ConnectionBadge({
  connected,
  reconnecting,
  variant = 'dark',
}: {
  connected: boolean
  reconnecting: boolean
  variant?: 'dark' | 'light'
}) {
  const dark = variant === 'dark'
  if (connected && !reconnecting) {
    return (
      <div
        className={`pointer-events-none absolute right-3 top-3 z-20 inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium shadow-sm backdrop-blur ${
          dark ? 'bg-black/35 text-emerald-100' : 'bg-white/90 text-emerald-800 border border-emerald-200'
        }`}
        role="status"
      >
        <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden />
        Conectado a la clínica
      </div>
    )
  }

  return (
    <div
      className={`pointer-events-none absolute right-3 top-3 z-20 inline-flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium shadow-sm backdrop-blur ${
        dark
          ? 'animate-pulse bg-black/45 text-amber-100'
          : 'animate-pulse border border-rose-300 bg-amber-50 text-rose-900'
      }`}
      role="status"
    >
      <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-rose-500" aria-hidden />
      Reconectando con el servidor…
    </div>
  )
}

function IdleScreen({ clinicName }: { clinicName: string }) {
  return (
    <div className="relative flex min-h-[100dvh] flex-col items-center justify-center overflow-hidden bg-gradient-to-b from-slate-900 via-teal-950 to-slate-900 px-6 text-center">
      <div
        className="pointer-events-none absolute inset-0 opacity-30"
        style={{
          backgroundImage:
            'radial-gradient(circle at 20% 20%, rgba(45,212,191,0.25), transparent 40%), radial-gradient(circle at 80% 70%, rgba(14,165,233,0.2), transparent 45%)',
        }}
      />
      <div className="relative z-10 max-w-xl space-y-5">
        <p className="text-sm font-semibold uppercase tracking-[0.28em] text-teal-200/90">
          Mi Historia Dental
        </p>
        <h1 className="font-serif text-4xl font-semibold tracking-tight text-white sm:text-5xl">
          {clinicName || 'Clínica dental'}
        </h1>
        <p className="text-lg text-teal-50/85 sm:text-xl">
          Esperando indicación del profesional…
        </p>
        <div className="mx-auto mt-6 h-1.5 w-24 animate-pulse rounded-full bg-teal-300/70" />
      </div>
    </div>
  )
}

function SuccessScreen() {
  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-teal-50 px-6 text-center">
      <div className="max-w-xl space-y-4">
        <p className="text-5xl font-semibold text-teal-800" aria-hidden>
          ✓
        </p>
        <h1 className="text-3xl font-semibold leading-snug text-slate-900 sm:text-4xl">
          Firma registrada con éxito
        </h1>
        <p className="text-lg text-slate-600">Devolviendo la tableta al modo espera…</p>
      </div>
    </div>
  )
}

function StillThereModal({
  onStay,
}: {
  onStay: () => void
}) {
  return (
      <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 px-5 backdrop-blur-[2px]"
      role="alertdialog"
      aria-labelledby="kiosk-still-there-title"
      aria-describedby="kiosk-still-there-desc"
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-xl">
        <h2 id="kiosk-still-there-title" className="text-2xl font-semibold text-slate-900">
          ¿Sigue ahí?
        </h2>
        <p id="kiosk-still-there-desc" className="mt-3 text-base text-slate-600">
          No hemos detectado actividad. Toque el botón para continuar firmando, o la tableta
          volverá sola a la pantalla de espera.
        </p>
        <button
          type="button"
          className="mt-6 min-h-14 w-full rounded-xl bg-teal-700 text-lg font-semibold text-white"
          onClick={onStay}
        >
          Sí, sigo aquí
        </button>
      </div>
    </div>
  )
}

function EvolutionReadScreen({
  title,
  contentText,
  onDone,
}: {
  title: string
  contentText: string
  onDone: () => void
}) {
  return (
    <div className="mx-auto flex min-h-[100dvh] w-full max-w-3xl flex-col px-5 py-8 sm:px-8">
      <header className="mb-6">
        <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">
          Mi Historia Dental
        </p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
          {title || 'Nota de evolución'}
        </h1>
        <p className="mt-3 text-base text-slate-600">
          Esta nota es del odontólogo. Puede leerla aquí. La firma queda en el computador del
          profesional, con su registro ReTHUS.
        </p>
      </header>
      <article className="mb-6 flex-1 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-sm">
        <pre className="whitespace-pre-wrap font-sans text-base leading-relaxed text-slate-800">
          {contentText || 'Sin contenido.'}
        </pre>
      </article>
      <button
        type="button"
        className="mt-auto min-h-14 w-full rounded-xl bg-teal-700 text-xl font-semibold text-white"
        onClick={onDone}
      >
        Listo
      </button>
    </div>
  )
}

function readConsentQueue(event: KioskTriggerEvent | null): KioskConsentQueueItem[] {
  if (!event) return []
  const fromPayload = Array.isArray(event.payload?.consentQueue)
    ? event.payload!.consentQueue!
    : []
  if (fromPayload.length > 0) return fromPayload
  const form = (event.payload?.formData || {}) as Record<string, unknown>
  return Array.isArray(form.consentQueue) ? (form.consentQueue as KioskConsentQueueItem[]) : []
}

function DocumentSignScreen({
  title,
  contentText,
  acceptLabels,
  signerIsGuardian,
  guardianName,
  guardianDocument,
  guardianRelationship = '',
  onGuardianChange,
  progressLabel,
  signatureResetKey,
  busy,
  error,
  onActivity,
  onSubmit,
  signatureDataUrl,
  onSignatureSnapshot,
}: {
  title: string
  contentText: string
  /** Cada texto es una casilla que el paciente debe marcar antes de firmar. */
  acceptLabels: string[]
  signerIsGuardian: boolean
  guardianName: string
  guardianDocument: string
  guardianRelationship?: string
  onGuardianChange?: (patch: {
    guardianName?: string
    guardianDocument?: string
    guardianRelationship?: string
  }) => void
  /** Ej. "Documento 1 de 3: Ortodoncia" */
  progressLabel?: string
  /** Cambia al avanzar en la cola: fuerza trazo nuevo (no reutilizar firma). */
  signatureResetKey?: string
  busy: boolean
  error: string | null
  onActivity: () => void
  onSubmit: (input: {
    signatureBase64: string
    accepted: boolean
    signatureMeta: {
      signatureMethod: 'canvas_biometric'
      strokeCount: number
      captureStartedAt: string
      captureEndedAt: string
      canvasWidth: number
      canvasHeight: number
    }
  }) => void
  signatureDataUrl?: string | null
  onSignatureSnapshot?: (dataUrl: string | null) => void
}) {
  const signatureRef = useRef<SignaturePadHandle>(null)
  const [accepted, setAccepted] = useState<boolean[]>(() => acceptLabels.map(() => false))
  const [localError, setLocalError] = useState<string | null>(null)

  useEffect(() => {
    setAccepted(acceptLabels.map(() => false))
    setLocalError(null)
    signatureRef.current?.clear?.()
  }, [signatureResetKey, acceptLabels.length])

  const canSign = acceptLabels.length === 0 || accepted.every(Boolean)
  const guardianReady =
    !signerIsGuardian ||
    Boolean(
      guardianName.trim() &&
        guardianDocument.trim() &&
        (!onGuardianChange || guardianRelationship.trim()),
    )
  const signatureHeading = signerIsGuardian
    ? 'Firma del acudiente / representante legal'
    : 'Firma del paciente'

  return (
    <div
      className="mx-auto flex min-h-[100dvh] w-full max-w-3xl flex-col px-5 py-8 sm:px-8"
      onPointerDown={onActivity}
      onKeyDown={onActivity}
    >
      <header className="mb-6">
        <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">
          Mi Historia Dental
        </p>
        {progressLabel ? (
          <p className="mt-2 text-base font-medium text-teal-800">{progressLabel}</p>
        ) : null}
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
          {title || 'Documento para firmar'}
        </h1>
      </header>

      <article className="mb-6 max-h-[50vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-sm">
        <pre className="whitespace-pre-wrap font-sans text-base leading-relaxed text-slate-800">
          {contentText || 'Sin contenido.'}
        </pre>
      </article>

      {acceptLabels.length > 0 ? (
        <div className="mb-6 space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
          {acceptLabels.map((label, index) => (
            <label key={label} className="flex items-start gap-3 text-base text-slate-800">
              <input
                type="checkbox"
                className="mt-1 h-5 w-5"
                checked={accepted[index] === true}
                onChange={(event) => {
                  onActivity()
                  setAccepted((current) => {
                    const next = acceptLabels.map((_, item) => current[item] === true)
                    next[index] = event.target.checked
                    return next
                  })
                }}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      ) : null}

      {signerIsGuardian ? (
        <div className="mb-4 space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-base text-amber-950">
          <p className="font-semibold">Firma del acudiente / representante legal</p>
          <p className="text-sm">
            Si el paciente es menor de edad o actúa un representante, complete los datos. Puede
            reutilizarlos en el siguiente documento; la firma debe trazarse de nuevo en cada uno.
          </p>
          {onGuardianChange ? (
            <div className="grid gap-2 sm:grid-cols-3">
              <input
                className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm"
                placeholder="Nombre completo *"
                value={guardianName}
                onChange={(event) => {
                  onActivity()
                  onGuardianChange({ guardianName: event.target.value })
                }}
              />
              <input
                className="rounded-lg border border-amber-300 bg-white px-3 py-2 font-mono text-sm"
                placeholder="Cédula *"
                value={guardianDocument}
                onChange={(event) => {
                  onActivity()
                  onGuardianChange({ guardianDocument: event.target.value })
                }}
              />
              <input
                className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm"
                placeholder="Parentesco *"
                value={guardianRelationship}
                onChange={(event) => {
                  onActivity()
                  onGuardianChange({ guardianRelationship: event.target.value })
                }}
              />
            </div>
          ) : guardianReady ? (
            <p className="mt-2">
              {guardianName} · C.C. {guardianDocument}
              {guardianRelationship ? ` · ${guardianRelationship}` : ''}
            </p>
          ) : (
            <p className="mt-2">
              Faltan el nombre y la cédula del acudiente. Devuelva la tableta al profesional para
              completarlos antes de firmar.
            </p>
          )}
        </div>
      ) : null}

      {guardianReady ? (
        <div className="mb-4" onPointerDown={onActivity}>
          <p className="mb-2 text-lg font-medium text-slate-800">{signatureHeading}</p>
          <p className="mb-2 text-sm text-slate-500">
            Trace al menos {MIN_SIGNATURE_STROKES} trazos con el dedo o el lápiz.
          </p>
          <SignaturePad
            ref={signatureRef}
            height={220}
            initialDataUrl={signatureDataUrl}
            onSnapshot={onSignatureSnapshot}
          />
        </div>
      ) : null}

      {(localError || error) && (
        <p role="alert" className="mb-3 text-base text-red-600">
          {localError || error}
        </p>
      )}

      <button
        type="button"
        disabled={busy || !canSign || !guardianReady}
        className="mt-auto min-h-14 w-full rounded-xl bg-teal-700 text-xl font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
        onClick={() => {
          onActivity()
          setLocalError(null)
          if (!guardianReady) {
            setLocalError('El acudiente debe identificarse con nombre y cédula antes de firmar.')
            return
          }
          if (acceptLabels.length > 0 && !canSign) {
            setLocalError('Marque las casillas de aceptación antes de firmar.')
            return
          }
          const capture = signatureRef.current?.getCapture() ?? null
          if (!capture) {
            setLocalError('Por favor firme en el recuadro antes de continuar.')
            return
          }
          if (capture.strokeCount < MIN_SIGNATURE_STROKES) {
            setLocalError(
              `La firma debe realizarse trazando al menos ${MIN_SIGNATURE_STROKES} trazos en el recuadro.`,
            )
            return
          }
          onSubmit({
            signatureBase64: capture.dataUrl,
            accepted: canSign,
            signatureMeta: {
              signatureMethod: 'canvas_biometric',
              strokeCount: capture.strokeCount,
              captureStartedAt: capture.captureStartedAt,
              captureEndedAt: capture.captureEndedAt,
              canvasWidth: capture.canvasWidth,
              canvasHeight: capture.canvasHeight,
            },
          })
        }}
      >
        {busy ? 'Enviando…' : 'Firmar y Enviar'}
      </button>
    </div>
  )
}

/**
 * Pantalla principal de la tableta esclava: IDLE hasta que el PC dispara una acción.
 */
export default function KioskApp() {
  const { clinicId, token } = useParams<{ clinicId: string; token: string }>()
  const [searchParams] = useSearchParams()
  const clinicNameParam = searchParams.get('clinicName') || ''

  useKioskWakeLock(true)

  const [screen, setScreen] = useState<KioskScreenState>('IDLE')
  const [clinicName, setClinicName] = useState(clinicNameParam)
  const [connected, setConnected] = useState(false)
  const [reconnecting, setReconnecting] = useState(false)
  const [socketError, setSocketError] = useState<string | null>(null)
  const [active, setActive] = useState<KioskTriggerEvent | null>(null)
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [stillThereOpen, setStillThereOpen] = useState(false)
  const [consentQueueIndex, setConsentQueueIndex] = useState(0)
  const [queueGuardian, setQueueGuardian] = useState({
    guardianName: '',
    guardianDocument: '',
    guardianRelationship: '',
  })
  const socketRef = useRef<KioskSocket | null>(null)
  const screenRef = useRef<KioskScreenState>('IDLE')
  const activeRef = useRef<KioskTriggerEvent | null>(null)
  const inactivityTimerRef = useRef<number | null>(null)
  const stillThereTimerRef = useRef<number | null>(null)
  /** Borrador del formulario y de la firma: no se borra si el socket se cae. */
  const intakeMemoryRef = useRef<Partial<KioskIntakeFormValues> | null>(null)
  const signatureMemoryRef = useRef<string | null>(null)

  screenRef.current = screen
  activeRef.current = active

  const intakeDefaults = useMemo(() => {
    const form = (active?.payload?.formData || {}) as Record<string, unknown>
    const datos = (form.datosBasicos || form) as Record<string, unknown>
    const names = splitFullName(datos.firstName, datos.lastName)
    return {
      firstName: names.firstName,
      lastName: names.lastName,
      documentType: (String(datos.documentType || 'CC') as 'CC') || 'CC',
      documentNumber: String(datos.documentNumber || ''),
      phone: String(datos.phone || ''),
      birthDate: normalizeBirthDate(datos.birthDate),
      email: String(datos.email || ''),
      patientIsMinor: form.esMenorDeEdad === true || datos.esMenorDeEdad === true ? 'si' : null,
      guardianName: String(form.guardianName || datos.guardianName || ''),
      guardianDocument: String(form.guardianDocument || datos.guardianDocument || ''),
      allergicToMedication:
        form.allergicToMedication === 'si' || form.allergicToMedication === 'no'
          ? form.allergicToMedication
          : null,
      hasHypertension:
        form.hasHypertension === 'si' || form.hasHypertension === 'no' ? form.hasHypertension : null,
      hasDiabetes: form.hasDiabetes === 'si' || form.hasDiabetes === 'no' ? form.hasDiabetes : null,
      takesAnticoagulants:
        form.takesAnticoagulants === 'si' || form.takesAnticoagulants === 'no'
          ? form.takesAnticoagulants
          : null,
    }
  }, [active])

  const clearInactivityTimers = useCallback(() => {
    if (inactivityTimerRef.current != null) {
      window.clearTimeout(inactivityTimerRef.current)
      inactivityTimerRef.current = null
    }
    if (stillThereTimerRef.current != null) {
      window.clearTimeout(stillThereTimerRef.current)
      stillThereTimerRef.current = null
    }
  }, [])

  const goIdle = useCallback(() => {
    clearInactivityTimers()
    intakeMemoryRef.current = null
    signatureMemoryRef.current = null
    setStillThereOpen(false)
    setScreen('IDLE')
    setActive(null)
    setBusy(false)
    setSubmitError(null)
    setConsentQueueIndex(0)
    setQueueGuardian({ guardianName: '', guardianDocument: '', guardianRelationship: '' })
  }, [clearInactivityTimers])

  const cancelForInactivity = useCallback(() => {
    const action = activeRef.current
    const socket = socketRef.current
    if (action && socket) {
      emitKioskCancelled(socket, {
        actionType: action.actionType,
        documentId: action.payload?.documentId,
        patientId: action.payload?.patientId,
        reason: 'inactivity',
      })
    }
    goIdle()
  }, [goIdle])

  const armStillThereGrace = useCallback(() => {
    if (stillThereTimerRef.current != null) {
      window.clearTimeout(stillThereTimerRef.current)
    }
    stillThereTimerRef.current = window.setTimeout(() => {
      cancelForInactivity()
    }, STILL_THERE_GRACE_MS)
  }, [cancelForInactivity])

  const bumpActivity = useCallback(() => {
    if (!isActiveFormScreen(screenRef.current)) return
    setStillThereOpen(false)
    if (stillThereTimerRef.current != null) {
      window.clearTimeout(stillThereTimerRef.current)
      stillThereTimerRef.current = null
    }
    if (inactivityTimerRef.current != null) {
      window.clearTimeout(inactivityTimerRef.current)
    }
    inactivityTimerRef.current = window.setTimeout(() => {
      if (!isActiveFormScreen(screenRef.current)) return
      setStillThereOpen(true)
      armStillThereGrace()
    }, INACTIVITY_MS)
  }, [armStillThereGrace])

  useEffect(() => {
    if (!token) {
      setSocketError('Enlace de kiosco inválido.')
      return
    }

    const socket = connectKioskSocket({
      token,
      clinicName: clinicNameParam || undefined,
    })
    socketRef.current = socket

    const onConnect = () => {
      setConnected(true)
      setReconnecting(false)
      setSocketError(null)
    }
    const onDisconnect = () => {
      // El formulario, el borrador y la firma siguen en memoria (estado + refs).
      setConnected(false)
      setReconnecting(true)
    }
    const onReconnectAttempt = () => {
      // Conserva el JWT del enlace QR en cada reintento.
      socket.auth = {
        token,
        mode: 'kiosk',
        clinicName: clinicNameParam || '',
      }
      setReconnecting(true)
      setConnected(false)
    }
    const onReady = (payload: { clinicName?: string | null }) => {
      if (payload?.clinicName) setClinicName(payload.clinicName)
    }
    const onError = (error: Error) => {
      setReconnecting(true)
      setConnected(false)
      setSocketError(error.message || 'No se pudo conectar al servidor.')
    }

    socket.on('connect', onConnect)
    socket.on('reconnect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('reconnect_attempt', onReconnectAttempt)
    socket.on('kiosk:ready', onReady)
    socket.on('connect_error', onError)

    const stopTrigger = onKioskTrigger(socket, (event) => {
      intakeMemoryRef.current = null
      signatureMemoryRef.current = null
      setSubmitError(null)
      setStillThereOpen(false)
      setConsentQueueIndex(0)
      const queue = readConsentQueue(event)
      const first = queue[0]
      const form = (event.payload?.formData || {}) as Record<string, unknown>
      setQueueGuardian({
        guardianName: String(first?.guardianName || form.guardianName || ''),
        guardianDocument: String(first?.guardianDocument || form.guardianDocument || ''),
        guardianRelationship: String(
          first?.guardianRelationship || form.guardianRelationship || '',
        ),
      })
      setActive(event)
      setScreen(screenForAction(event.actionType))
    })

    return () => {
      stopTrigger()
      socket.off('connect', onConnect)
      socket.off('reconnect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('reconnect_attempt', onReconnectAttempt)
      socket.off('kiosk:ready', onReady)
      socket.off('connect_error', onError)
      socket.disconnect()
      socketRef.current = null
    }
  }, [clinicNameParam, token])

  // Armar / limpiar el timer de inactividad al entrar o salir de un formulario.
  useEffect(() => {
    if (isActiveFormScreen(screen)) {
      bumpActivity()
      return
    }
    clearInactivityTimers()
    setStillThereOpen(false)
  }, [screen, bumpActivity, clearInactivityTimers])

  useEffect(() => () => clearInactivityTimers(), [clearInactivityTimers])

  const markSuccessThenIdle = () => {
    clearInactivityTimers()
    setStillThereOpen(false)
    setScreen('SUCCESS')
    window.setTimeout(() => goIdle(), SUCCESS_HOLD_MS)
  }

  const persistSignature = async (input: {
    signatureBase64: string
    formData?: Record<string, unknown>
  }) => {
    const socket = socketRef.current
    const action = active
    if (!socket || !action) {
      throw new Error('La tableta no está conectada. Espere un momento e intente de nuevo.')
    }
    const payload: KioskTriggerPayload = action.payload || {}
    const form = (input.formData || {}) as Record<string, unknown>
    const result = await submitKioskSignature(socket, {
      documentType: action.actionType,
      documentId: String(form.documentId || payload.documentId || ''),
      patientId: payload.patientId,
      title: String(form.title || payload.title || ''),
      contentText: String(form.contentText || payload.contentText || ''),
      signatureBase64: input.signatureBase64,
      formData: input.formData,
    })
    if (!result.ok) {
      throw new Error(result.message || 'No se pudo registrar la firma.')
    }
  }

  if (!token || !clinicId) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-rose-50 px-6 text-center text-rose-800">
        Enlace de kiosco inválido. Solicite uno nuevo en recepción.
      </div>
    )
  }

  const connectionBadge = (
    <ConnectionBadge
      connected={connected}
      reconnecting={reconnecting || !connected}
      variant={screen === 'IDLE' ? 'dark' : 'light'}
    />
  )

  const stillThereOverlay = stillThereOpen ? (
    <StillThereModal
      onStay={() => {
        bumpActivity()
      }}
    />
  ) : null

  if (screen === 'SUCCESS') {
    return (
      <div className="relative">
        {connectionBadge}
        <SuccessScreen />
      </div>
    )
  }

  if (screen === 'SHOW_INTAKE') {
    return (
      <div
        className="relative"
        onPointerDown={bumpActivity}
        onKeyDown={bumpActivity}
        onInput={bumpActivity}
      >
        {connectionBadge}
        {stillThereOverlay}
        <KioskIntake
          initialValues={{
            ...intakeDefaults,
            ...(intakeMemoryRef.current ?? {}),
          }}
          signatureDataUrl={signatureMemoryRef.current}
          onSignatureSnapshot={(dataUrl) => {
            signatureMemoryRef.current = dataUrl
          }}
          onDraftChange={(values) => {
            intakeMemoryRef.current = values
          }}
          successMessage="Firma registrada con éxito"
          successHoldMs={SUCCESS_HOLD_MS}
          onSuccessComplete={goIdle}
          submitLabel="Finalizar y Enviar"
          onRemoteSubmit={async (payload) => {
            bumpActivity()
            await persistSignature({
              signatureBase64: payload.signatureBase64,
              formData: {
                datosBasicos: payload.datosBasicos,
                anamnesis: payload.anamnesis,
                esMenorDeEdad: payload.datosBasicos.esMenorDeEdad,
                guardianName: payload.datosBasicos.guardianName,
                guardianDocument: payload.datosBasicos.guardianDocument,
              },
            })
          }}
        />
      </div>
    )
  }

  if (screen === 'SHOW_EVOLUTION' || active?.patientMaySign === false) {
    return (
      <div className="relative" onPointerDown={bumpActivity} onKeyDown={bumpActivity} onInput={bumpActivity}>
        {connectionBadge}
        {stillThereOverlay}
        <EvolutionReadScreen
          title={active?.payload?.title || 'Nota de evolución'}
          contentText={active?.payload?.contentText || ''}
          onDone={() => {
            const action = activeRef.current
            const socket = socketRef.current
            if (action && socket) {
              emitKioskCancelled(socket, {
                actionType: action.actionType,
                documentId: action.payload?.documentId,
                patientId: action.payload?.patientId,
                reason: 'viewed',
              })
            }
            goIdle()
          }}
        />
      </div>
    )
  }

  if (screen === 'SHOW_CONSENT' || screen === 'SHOW_PLAN') {
    const form = (active?.payload?.formData || {}) as Record<string, unknown>
    const queue = readConsentQueue(active)
    const queueActive = screen === 'SHOW_CONSENT' && queue.length > 0
    const currentItem = queueActive ? queue[Math.min(consentQueueIndex, queue.length - 1)] : null
    const signerIsGuardian =
      currentItem?.signerRole === 'guardian' ||
      form.esMenorDeEdad === true ||
      form.signerRole === 'guardian'
    const isPlan = screen === 'SHOW_PLAN'
    const acceptLabels = isPlan
      ? [
          signerIsGuardian
            ? 'Como representante legal, he leído y acepto el plan de tratamiento y el presupuesto.'
            : 'He leído y acepto el plan de tratamiento y el presupuesto.',
        ]
      : [
          signerIsGuardian
            ? 'Como representante legal, he leído y acepto el texto del consentimiento informado.'
            : 'He leído y acepto el texto del consentimiento informado.',
          'Autorizo el tratamiento de mis datos personales con fines clínicos.',
        ]
    const documentTitle =
      currentItem?.title ||
      active?.payload?.title ||
      (isPlan ? 'Plan de tratamiento y presupuesto' : 'Consentimiento informado')
    const documentText =
      currentItem?.renderedTextSnapshot || active?.payload?.contentText || ''
    const documentId = currentItem
      ? `${String(active?.payload?.patientId || form.patientId || 'patient')}:${currentItem.id}`
      : active?.payload?.documentId
    const progressLabel =
      queueActive && queue.length > 1
        ? `Documento ${consentQueueIndex + 1} de ${queue.length}: ${documentTitle}`
        : undefined

    return (
      <div className="relative" onPointerDown={bumpActivity} onKeyDown={bumpActivity} onInput={bumpActivity}>
        {connectionBadge}
        {stillThereOverlay}
        <DocumentSignScreen
          key={`${active?.actionType || screen}:${documentId || ''}:${consentQueueIndex}`}
          title={documentTitle}
          contentText={documentText}
          progressLabel={progressLabel}
          signatureResetKey={`${documentId || 'doc'}:${consentQueueIndex}`}
          acceptLabels={acceptLabels}
          signerIsGuardian={signerIsGuardian}
          guardianName={
            queueActive ? queueGuardian.guardianName : String(form.guardianName || '')
          }
          guardianDocument={
            queueActive ? queueGuardian.guardianDocument : String(form.guardianDocument || '')
          }
          guardianRelationship={
            queueActive
              ? queueGuardian.guardianRelationship
              : String(form.guardianRelationship || '')
          }
          onGuardianChange={
            signerIsGuardian
              ? (patch) => setQueueGuardian((prev) => ({ ...prev, ...patch }))
              : undefined
          }
          busy={busy}
          error={submitError}
          signatureDataUrl={null}
          onSignatureSnapshot={(dataUrl) => {
            signatureMemoryRef.current = dataUrl
          }}
          onActivity={bumpActivity}
          onSubmit={({ signatureBase64, accepted, signatureMeta }) => {
            setBusy(true)
            setSubmitError(null)
            const guardianPayload = signerIsGuardian
              ? {
                  guardianName: queueActive
                    ? queueGuardian.guardianName
                    : String(form.guardianName || ''),
                  guardianDocument: queueActive
                    ? queueGuardian.guardianDocument
                    : String(form.guardianDocument || ''),
                  guardianRelationship: queueActive
                    ? queueGuardian.guardianRelationship
                    : String(form.guardianRelationship || ''),
                  signerRole: 'guardian' as const,
                  esMenorDeEdad: true,
                }
              : {
                  signerRole: (currentItem?.signerRole || form.signerRole || 'patient') as string,
                }
            void persistSignature({
              signatureBase64,
              formData: {
                ...(active?.payload?.formData || {}),
                ...guardianPayload,
                accepted,
                signatureMeta,
                activeConsentId: currentItem?.id || form.activeConsentId,
                documentId,
                queueIndex: consentQueueIndex,
                queueTotal: queueActive ? queue.length : 1,
              },
            })
              .then(() => {
                signatureMemoryRef.current = null
                if (queueActive && consentQueueIndex + 1 < queue.length) {
                  const nextIndex = consentQueueIndex + 1
                  const next = queue[nextIndex]
                  setConsentQueueIndex(nextIndex)
                  setBusy(false)
                  setActive((prev) => {
                    if (!prev) return prev
                    const patientId = String(prev.payload?.patientId || form.patientId || '')
                    return {
                      ...prev,
                      payload: {
                        ...prev.payload,
                        documentId: `${patientId}:${next.id}`,
                        title: next.title,
                        contentText: next.renderedTextSnapshot,
                        formData: {
                          ...(prev.payload?.formData || {}),
                          activeConsentId: next.id,
                          templateId: next.templateId,
                          signerRole: next.signerRole,
                          guardianName:
                            queueGuardian.guardianName || next.guardianName || '',
                          guardianDocument:
                            queueGuardian.guardianDocument || next.guardianDocument || '',
                          guardianRelationship:
                            queueGuardian.guardianRelationship ||
                            next.guardianRelationship ||
                            '',
                          queueIndex: nextIndex,
                          queueTotal: queue.length,
                        },
                      },
                    }
                  })
                  bumpActivity()
                  return
                }
                markSuccessThenIdle()
              })
              .catch((error: unknown) => {
                setBusy(false)
                setSubmitError(
                  error instanceof Error ? error.message : 'No se pudo registrar la firma.',
                )
              })
          }}
        />
      </div>
    )
  }

  return (
    <div className="relative">
      {connectionBadge}
      <IdleScreen clinicName={clinicName || decodeURIComponent(clinicId)} />
      {socketError && !reconnecting ? (
        <div className="pointer-events-none absolute bottom-4 left-0 right-0 text-center text-xs text-rose-200/90">
          {socketError}
        </div>
      ) : null}
    </div>
  )
}
