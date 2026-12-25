import { useLayoutEffect, useRef, type RefObject } from 'react'
import { milliseconds } from '@/mobile/keyboardFollow'

/** Room left around a growing box so that its shadow is not cut while it opens. */
const SHADOW = 40

/**
 * @@@phone-menu-slide — once the panel has changed what it shows, whatever has to move slides there and a taller box opens
 * downward: `translate` and `clip-path` from where each stood, ❌ a transition of top/height/margin, which lays the menu out
 * again on every frame (check-panel-motion). The first placement is the entry animation's.
 */
export function usePhoneMenuSlide(changed: RefObject<boolean>, boxes: () => (Element | null | undefined)[], layout: unknown) {
  const stood = useRef(new WeakMap<Element, { top: number; height: number }>())
  useLayoutEffect(() => {
    for (const box of boxes()) {
      if (!(box instanceof HTMLElement)) continue
      // offset*: the laid-out box, whatever transform it is being drawn with.
      const now = { top: box.offsetTop, height: box.offsetHeight }
      const before = stood.current.get(box)
      stood.current.set(box, now)
      if (!before || !changed.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) continue
      const rise = before.top - now.top, grown = now.height - before.height
      if (rise === 0 && grown <= 0) continue
      const style = getComputedStyle(box)
      const from: Keyframe = { translate: `0 ${rise}px` }, to: Keyframe = { translate: '0 0' }
      if (grown > 0) {
        from.clipPath = `inset(-${SHADOW}px -${SHADOW}px ${grown}px -${SHADOW}px round ${style.borderRadius})`
        to.clipPath = `inset(-${SHADOW}px round ${style.borderRadius})`
      }
      box.animate?.([from, to], { duration: milliseconds(style.getPropertyValue('--dur-med')) || 0, easing: style.getPropertyValue('--ease').trim() || 'ease' })
    }
  }, [layout]) // eslint-disable-line react-hooks/exhaustive-deps -- the boxes are read where the new layout put them
}
