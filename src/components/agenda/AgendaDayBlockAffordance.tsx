import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'

const LONG_PRESS_MS = 450

interface AgendaDayBlockAffordanceProps {
  day: string
  dayBlocked: boolean
  className?: string
  style?: React.CSSProperties
  title?: string
  onOpenDay?: () => void
  onBlockDay?: (date: string) => void
  onContextMenu?: (event: ReactMouseEvent<HTMLElement>) => void
  children: ReactNode
}

/**
 * Encabezado de fecha: al pasar el cursor o mantener el dedo muestra
 * «Bloquear día» sin interferir con el clic normal para abrir el día.
 */
export function AgendaDayBlockAffordance({
  day,
  dayBlocked,
  className = '',
  style,
  title,
  onOpenDay,
  onBlockDay,
  onContextMenu,
  children,
}: AgendaDayBlockAffordanceProps) {
  const [showBlock, setShowBlock] = useState(false)
  const timerRef = useRef<number | null>(null)
  const longPressedRef = useRef(false)

  const clearTimer = () => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  useEffect(() => () => clearTimer(), [])

  if (dayBlocked || !onBlockDay) {
    return (
      <button
        type="button"
        className={className}
        style={style}
        title={title}
        onClick={() => onOpenDay?.()}
        onContextMenu={onContextMenu}
      >
        {children}
      </button>
    )
  }

  return (
    <div
      className={`relative ${className}`}
      style={style}
      onMouseEnter={() => setShowBlock(true)}
      onMouseLeave={() => {
        clearTimer()
        setShowBlock(false)
      }}
      onContextMenu={onContextMenu}
      onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return
        longPressedRef.current = false
        clearTimer()
        timerRef.current = window.setTimeout(() => {
          longPressedRef.current = true
          setShowBlock(true)
        }, LONG_PRESS_MS)
      }}
      onPointerUp={clearTimer}
      onPointerCancel={clearTimer}
      onPointerLeave={clearTimer}
    >
      <button
        type="button"
        className="flex h-full w-full flex-col items-center justify-center px-1 py-2 text-center"
        title={title}
        onClick={() => {
          if (longPressedRef.current) {
            longPressedRef.current = false
            return
          }
          onOpenDay?.()
        }}
      >
        {children}
      </button>
      {showBlock && (
        <button
          type="button"
          className="absolute inset-x-0.5 bottom-0.5 z-20 rounded bg-black px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-white shadow hover:bg-slate-900"
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setShowBlock(false)
            onBlockDay(day)
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          Bloquear día
        </button>
      )}
    </div>
  )
}
