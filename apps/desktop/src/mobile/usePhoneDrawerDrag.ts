import { useRef, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import { GestureVelocity } from './gestureVelocity'
import type { PhoneBackLayer } from './phoneBackLayer'

/** A release faster than this (px/s) closes a drawer that was pulled only a little way. */
const DRAWER_FLICK = 450

interface PhoneDrawerDrag {
  /** The box that follows the finger. */
  drawer: RefObject<HTMLElement | null>
  /** The shade over the page: it fades as the drawer goes down. */
  shade?: RefObject<HTMLElement | null>
  /** Draws what moves with the pull: how far down of the drawer's own height, all of it once let go to close; null: it
   * settles back, nothing is pulled any more. */
  follow?: (dy: number | null, height: number) => void
  onClose: () => void
  /** Pulled this far down, letting go closes the drawer. */
  closeAt: number
  /** How much of an upward pull the drawer follows. */
  stretch: number
}

/**
 * @@@phone-drawer-drag - the head of a phone drawer is where a finger pulls it down (tokens.css @@@phone-drawer). The
 * drawer follows the finger wherever it moves until it lifts; far or fast enough down it goes on from there and closes,
 * else it settles back. A pull that began on a key of the head is not also that key's tap. `head` is spread on the head,
 * whose CSS has `touch-action: none`. Back (`back`, phoneBackLayer) takes it down the same way, also from a finger that has
 * it: that one moves nothing more until it presses again, after back has let the drawer go.
 */
export function usePhoneDrawerDrag({ drawer, shade, follow, onClose, closeAt, stretch }: PhoneDrawerDrag) {
  const pulled = useRef(false)
  const pointer = useRef<number | null>(null)
  const byBack = useRef(false)
  const endPull = useRef<() => void>(undefined)
  const height = useRef(0)
  const pull = (box: HTMLElement, dy: number) => {
    box.setAttribute('data-dragging', '')
    box.style.translate = `0 ${dy}px`
    shade?.current?.style.setProperty('opacity', String(1 - Math.min(1, Math.max(0, dy / height.current))))
    follow?.(dy, height.current)
  }
  const letGo = (box: HTMLElement, closes: boolean) => {
    box.removeAttribute('data-dragging')
    shade?.current?.style.removeProperty('opacity')
    if (closes) {
      // Down from where the finger left it, the way its closing style goes.
      box.style.translate = '0 104%'
      follow?.(height.current, height.current)
      onClose()
    } else {
      box.style.removeProperty('translate')
      follow?.(null, height.current)
    }
  }
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    const box = drawer.current
    if (!box || pointer.current !== null) return
    pulled.current = false
    if (byBack.current) return
    const id = event.pointerId, from = event.clientY
    const velocity = new GestureVelocity()
    let dy = 0
    pointer.current = id
    height.current = box.offsetHeight
    velocity.add(event.clientX, event.clientY, event.timeStamp)
    const move = (next: globalThis.PointerEvent) => {
      if (next.pointerId !== id || !drawer.current) return
      velocity.add(next.clientX, next.clientY, next.timeStamp)
      const raw = next.clientY - from
      if (!pulled.current && Math.abs(raw) <= 5) return
      pulled.current = true
      dy = raw < 0 ? raw * stretch : raw
      pull(box, dy)
    }
    const end = (next: globalThis.PointerEvent) => {
      if (next.pointerId !== id) return
      endPull.current?.()
      if (!pulled.current) return
      velocity.add(next.clientX, next.clientY, next.timeStamp)
      letGo(box, next.type === 'pointerup' && (dy >= closeAt || (dy > 20 && velocity.read().y > DRAWER_FLICK)))
    }
    endPull.current = () => {
      endPull.current = undefined
      pointer.current = null
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }
  const onClickCapture = (event: MouseEvent<HTMLElement>) => {
    if (!pulled.current) return
    pulled.current = false
    event.preventDefault()
    event.stopPropagation()
  }
  const back: PhoneBackLayer = {
    follow(dx) {
      const box = drawer.current
      if (dx === null) {
        // The drawer may be gone by now (another conversation came): the next one is a finger's again.
        if (box && byBack.current) letGo(box, false)
        byBack.current = false
        return
      }
      if (!box) return
      if (!byBack.current) { endPull.current?.(); height.current = box.offsetHeight }
      byBack.current = true
      pull(box, dx)
    },
    close() {
      const box = drawer.current
      byBack.current = false
      endPull.current?.()
      if (!box) return onClose()
      height.current = box.offsetHeight
      letGo(box, true)
    },
  }
  return { head: { onPointerDown, onClickCapture }, back }
}
