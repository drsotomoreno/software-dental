import { formatSchedulerSlotLabel, isLunchHourSlot } from '@/constants/procedures'

/** Etiqueta del eje horario (izquierda del grid): fuente grande + fondo propio. */
export function SchedulerTimeGutterLabel({
  slot,
  heightPx,
}: {
  slot: string
  heightPx: number
}) {
  const hourMark = slot.endsWith(':00')
  return (
    <div
      className={`flex items-start justify-end border-b border-slate-200 bg-slate-50 px-1 pt-0.5 ${
        isLunchHourSlot(slot) ? 'agenda-lunch-slot' : ''
      }`}
      style={{ height: heightPx }}
    >
      <span
        className={`inline-block max-w-full truncate rounded-md px-1.5 py-0.5 font-semibold tabular-nums leading-tight ${
          hourMark
            ? 'bg-slate-200 text-[13px] text-slate-800'
            : 'bg-slate-100 text-[12px] text-slate-600'
        }`}
      >
        {formatSchedulerSlotLabel(slot)}
      </span>
    </div>
  )
}
