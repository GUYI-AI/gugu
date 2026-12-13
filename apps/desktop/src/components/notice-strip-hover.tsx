import { useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { setNoticeStripHovered } from '@/lib/notices'

/**
 * Tells lib/notices when the pointer is on a toast strip (`onHoverChange`), on the same terms sonner pauses the strip's
 * timers: over it, or pressed on it until released. A layout-free wrapper, so the strip's own styling is untouched.
 * A press ends wherever it is released or cancelled: pressed on the strip, dragged off and let go elsewhere, the strip
 * never hears that pointerup — so the release is heard on the window, or the press (and every countdown it pauses,
 * such as an undo window) would hold forever.
 */
export function StripHover({ toasterId, endTouchRef, children }: {
  toasterId: string | undefined; endTouchRef: RefObject<(() => void) | null>; children: ReactNode
}) {
  const state = useRef({ over: false, pressed: false, touch: null as number | null })
  /** Takes the current press's window listeners off; null = not pressed. */
  const endPress = useRef<(() => void) | null>(null)
  const report = () => setNoticeStripHovered(toasterId, state.current.over || state.current.pressed)
  useLayoutEffect(
    () => () => {
      endPress.current?.()
      state.current.touch = null
      state.current.pressed = false
      setNoticeStripHovered(toasterId, false)
    },
    [toasterId]
  )
  // Release both the compatibility hover and Sonner's independent interaction
  // pause. Never synthesize a pointerup (swipe) or click (action).
  const finishTouch = () => {
    endPress.current?.()
    state.current.touch = null
    state.current.over = state.current.pressed = false
    endTouchRef.current?.()
    report()
  }
  const clicked = (click: MouseEvent) => {
    const id = state.current.touch
    if (id !== null && click.detail > 0 && 'pointerId' in click && click.pointerId === id) finishTouch()
  }
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    state.current.touch = event.pointerType === 'touch' ? event.pointerId : null
    state.current.pressed = true
    report()
    if (endPress.current) return
    const view = event.currentTarget.ownerDocument.defaultView ?? window
    const released = (up: PointerEvent) => {
      if (state.current.touch !== null && up.pointerId !== state.current.touch) return
      if (state.current.touch !== null && up.type === 'pointercancel') return finishTouch()
      endPress.current?.()
      state.current.pressed = false
      report()
    }
    view.addEventListener('click', clicked, true)
    view.addEventListener('pointerup', released, true)
    view.addEventListener('pointercancel', released, true)
    endPress.current = () => {
      view.removeEventListener('click', clicked, true)
      view.removeEventListener('pointerup', released, true)
      view.removeEventListener('pointercancel', released, true)
      endPress.current = null
    }
  }
  return (
    <div
      className="gugu-notice-strip"
      onMouseEnter={() => { state.current.over = true; report() }}
      onMouseLeave={() => { state.current.over = false; report() }}
      onPointerDown={onPointerDown}
      // A compatibility mouseover can also arrive after a normal up removed the window listener.
      onClickCapture={event => clicked(event.nativeEvent)}
    >
      {children}
    </div>
  )
}
