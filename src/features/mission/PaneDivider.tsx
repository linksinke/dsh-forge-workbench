import { useEffect, useRef, type PointerEvent } from 'react'

interface Props {
  label: string
  orientation: 'vertical' | 'horizontal'
  value: number
  min: number
  max: number
  direction?: 1 | -1
  className?: string
  onChange: (value: number) => void
  onActiveChange?: (active: boolean) => void
}
export function PaneDivider({ label, orientation, value, min, max, direction = 1, className = '', onChange, onActiveChange }: Props) {
  const drag = useRef<{ id: number; at: number; value: number } | null>(null)
  const frame = useRef(0)
  const pending = useRef<number | undefined>(undefined)
  const callbacks = useRef({ onChange, onActiveChange })
  callbacks.current = { onChange, onActiveChange }
  const limit = (next: number) => Math.min(max, Math.max(min, next))
  const flush = () => { cancelAnimationFrame(frame.current); frame.current = 0; if (pending.current !== undefined) { callbacks.current.onChange(pending.current); pending.current = undefined } }
  const finish = () => { if (!drag.current) return; flush(); drag.current = null; callbacks.current.onActiveChange?.(false) }
  useEffect(() => () => { cancelAnimationFrame(frame.current); if (drag.current) callbacks.current.onActiveChange?.(false) }, [])
  const coordinate = (event: PointerEvent<HTMLDivElement>) => orientation === 'vertical' ? event.clientX : event.clientY
  return <div className={`pane-divider ${orientation} ${className}`} role="separator" aria-label={label} aria-orientation={orientation} aria-valuenow={Math.round(value)} aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)} aria-valuetext={`${Math.round(value)} 像素`} tabIndex={0}
    onPointerDown={event => { if (event.button !== 0 || drag.current) return; event.preventDefault(); event.currentTarget.focus(); drag.current = { id: event.pointerId, at: coordinate(event), value }; event.currentTarget.setPointerCapture(event.pointerId); callbacks.current.onActiveChange?.(true) }}
    onPointerMove={event => { const start = drag.current; if (!start || start.id !== event.pointerId) return; pending.current = limit(start.value + direction * (coordinate(event) - start.at)); if (!frame.current) frame.current = requestAnimationFrame(flush) }}
    onPointerUp={event => { if (drag.current?.id !== event.pointerId) return; finish(); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }}
    onPointerCancel={finish} onLostPointerCapture={finish}
    onKeyDown={event => {
      const negative = orientation === 'vertical' ? 'ArrowLeft' : 'ArrowUp'
      const positive = orientation === 'vertical' ? 'ArrowRight' : 'ArrowDown'
      if (![negative, positive, 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      onChange(event.key === 'Home' ? min : event.key === 'End' ? max : limit(value + (event.key === negative ? -1 : 1) * direction * (event.shiftKey ? 25 : 10)))
    }}><span /></div>
}
