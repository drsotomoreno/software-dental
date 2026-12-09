import type { MouseEvent } from 'react'

interface AgendaSlotCellProps {
  blocked: boolean
  blockMode: boolean
  lunch?: boolean
  /** Hay una cita en esta casilla: el fondo de almuerzo o de selección no puede taparla. */
  covered?: boolean
  selected: boolean
  /** Casilla activa para pegar texto (Ctrl/Cmd+V) sin modo multi-selección. */
  pasteFocused?: boolean
  selectionMode: boolean
  top: string
  height: string
  ariaLabel: string
  slotMarker: string
  note?: string
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
  onDoubleClick?: (event: MouseEvent<HTMLButtonElement>) => void
  onContextMenu: (event: MouseEvent<HTMLButtonElement>) => void
  /** Pegar texto del portapapeles como cita walk-in en esta casilla. */
  onPasteText?: (event: MouseEvent<HTMLButtonElement>) => void
}

/** Casilla horaria de la grilla. El arrastre y los botones del mouse la marcan. */
export function AgendaSlotCell({
  blocked,
  blockMode,
  lunch = false,
  covered = false,
  selected,
  pasteFocused = false,
  selectionMode,
  top,
  height,
  ariaLabel,
  slotMarker,
  note = '',
  onClick,
  onDoubleClick,
  onContextMenu,
  onPasteText,
}: AgendaSlotCellProps) {
  const showPasteButton =
    Boolean(onPasteText) && !blocked && !covered && !selectionMode && !blockMode

  return (
    <div
      className="group/slot absolute z-0 w-full"
      style={{ top, height }}
      data-agenda-slot-wrap={slotMarker}
      data-paste-focus={pasteFocused ? 'true' : 'false'}
    >
      <button
        type="button"
        data-agenda-slot={slotMarker}
        data-selected={selected ? 'true' : 'false'}
        data-paste-focus={pasteFocused ? 'true' : 'false'}
        aria-pressed={selected || pasteFocused}
        aria-label={ariaLabel}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        className={`absolute inset-0 w-full border-b border-black transition ${
          selectionMode ? 'touch-none' : ''
        } ${
          covered
            ? 'bg-transparent'
            : selectionMode
              ? `cursor-cell hover:bg-sky-100/80 ${lunch && !blocked && !selected ? 'agenda-lunch-slot' : ''}`
              : blocked
                ? 'cursor-not-allowed bg-black/5'
                : lunch
                  ? blockMode
                    ? 'agenda-lunch-slot hover:bg-black/10'
                    : 'agenda-lunch-slot hover:bg-dental-50/60'
                  : blockMode
                    ? 'hover:bg-black/10'
                    : 'hover:bg-dental-50/60'
        } ${selected && !covered ? 'agenda-slot-selected' : ''} ${
          pasteFocused && !selected && !covered ? 'agenda-slot-paste-focus' : ''
        }`}
      >
        {note && (
          <span className="pointer-events-none absolute inset-x-1 bottom-0.5 truncate text-left text-[9px] font-semibold text-sky-950">
            {note}
          </span>
        )}
      </button>
      {showPasteButton && (
        <button
          type="button"
          tabIndex={-1}
          className={`absolute right-0.5 top-0.5 z-[2] rounded border border-slate-300/80 bg-white/95 px-1 py-0.5 text-[9px] font-semibold leading-none text-slate-600 shadow-sm transition-opacity hover:border-slate-400 hover:text-slate-800 ${
            pasteFocused
              ? 'opacity-100'
              : 'opacity-0 group-hover/slot:opacity-100 group-focus-within/slot:opacity-100'
          }`}
          title="Pegar texto de hoja de cálculo como cita"
          aria-label="Pegar texto de hoja de cálculo como cita"
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onPasteText?.(event)
          }}
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
        >
          Pegar
        </button>
      )}
    </div>
  )
}

interface AgendaSlotSelectionHighlightProps {
  timeSlots: string[]
  totalSlots: number
  selectedTimes: string[]
}

/** Capa visible encima de citas y bloqueos para las casillas marcadas. */
export function AgendaSlotSelectionHighlight({
  timeSlots,
  totalSlots,
  selectedTimes,
}: AgendaSlotSelectionHighlightProps) {
  return selectedTimes.map((time) => {
    const index = timeSlots.indexOf(time)
    if (index < 0) return null
    return (
      <div
        key={time}
        className="agenda-slot-selected pointer-events-none absolute z-[8] w-full"
        style={{
          top: `${(index / totalSlots) * 100}%`,
          height: `${(1 / totalSlots) * 100}%`,
        }}
      >
        <span className="absolute left-1 top-1 flex h-4 w-4 items-center justify-center rounded bg-sky-700 text-[10px] font-bold leading-none text-white">
          ✓
        </span>
      </div>
    )
  })
}
