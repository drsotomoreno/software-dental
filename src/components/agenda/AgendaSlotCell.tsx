import type { MouseEvent } from 'react'

interface AgendaSlotCellProps {
  blocked: boolean
  blockMode: boolean
  lunch?: boolean
  /** Hay una cita en esta casilla: el fondo de almuerzo o de selección no puede taparla. */
  covered?: boolean
  selected: boolean
  selectionMode: boolean
  top: string
  height: string
  ariaLabel: string
  slotMarker: string
  note?: string
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
  onContextMenu: (event: MouseEvent<HTMLButtonElement>) => void
}

/** Casilla horaria de la grilla. El arrastre y los botones del mouse la marcan. */
export function AgendaSlotCell({
  blocked,
  blockMode,
  lunch = false,
  covered = false,
  selected,
  selectionMode,
  top,
  height,
  ariaLabel,
  slotMarker,
  note = '',
  onClick,
  onContextMenu,
}: AgendaSlotCellProps) {
  return (
    <button
      type="button"
      data-agenda-slot={slotMarker}
      data-selected={selected ? 'true' : 'false'}
      aria-pressed={selected}
      aria-label={ariaLabel}
      onClick={onClick}
      onContextMenu={onContextMenu}
      className={`absolute z-0 w-full border-b border-black transition ${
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
      } ${selected && !covered ? 'agenda-slot-selected' : ''}`}
      style={{ top, height }}
    >
      {note && (
        <span className="pointer-events-none absolute inset-x-1 bottom-0.5 truncate text-left text-[9px] font-semibold text-sky-950">
          {note}
        </span>
      )}
    </button>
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
