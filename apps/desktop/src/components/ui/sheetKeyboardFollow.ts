import { useLayoutEffect, useRef } from 'react'
import type { PhoneViewport } from '@/mobile/usePhoneViewport'

/** A CSS time as milliseconds ("200ms", "0.2s"). */
function milliseconds(value: string): number {
  const time = value.trim()
  return time.endsWith('ms') ? parseFloat(time) : parseFloat(time) * 1000
}

/**
 * @@@sheet-keyboard-follow - the keyboard resizes the whole WebView in one step (AndroidManifest adjustResize) and the phone
 * sheet is laid out in the visual viewport (Sheet.tsx), so its box lands in its new place in one frame. Layout stays the one
 * owner of where the sheet ends up; this only draws the way there: the distance the box was moved is put back on `translate`
 * and played down to zero over the phone motion (`--mobile-motion-duration` / `--mobile-motion-ease`, a decelerating curve).
 * Leave the popup's entrance transform independent. ❌ No transition of
 * top / height (a second mover nobody knows the landing of, see check-panel-motion).
 * The entrance slides a fixed distance — the sheet's height when it opened (`--gg-sheet-enter-from`, read by
 * gg-sheet-slide-up) — so a keyboard rising mid-entrance does not re-base a `translateY(100%)` on the new height.
 */
export function useSheetKeyboardFollow(element: HTMLElement | null, viewport: PhoneViewport | null) {
  const glide = useRef<{ animation: Animation; distance: number } | null>(null)
  const laidOutTop = useRef<number | null>(null)
  // A popup exists only while its sheet is open; the viewport has a height only in the phone shell (usePhoneViewport).
  const viewportHeight = viewport?.viewportHeight ?? null
  const viewportOffsetTop = viewport?.viewportOffsetTop ?? 0
  useLayoutEffect(() => {
    if (!element || viewportHeight === null) {
      glide.current?.animation.cancel()
      glide.current = null
      laidOutTop.current = null
      return
    }
    const top = viewportOffsetTop + element.offsetTop
    const previous = laidOutTop.current
    laidOutTop.current = top
    if (previous === null) {
      element.style.setProperty('--gg-sheet-enter-from', `${element.offsetHeight}px`)
      return
    }
    // A reversal may change targets. Carry just the unfinished, eased travel, not the popup's entrance transform.
    const prior = glide.current
    const remaining = prior ? prior.distance * (1 - (prior.animation.effect?.getComputedTiming().progress ?? 1)) : 0
    prior?.animation.cancel()
    const moved = previous + remaining - top
    if (moved === 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const style = getComputedStyle(element)
    // Only a descending card exposes its lower edge. On ascent keep the fixed layer inside the resized WebView:
    // translating it below the IME can clip the bottom of the form while it glides back into view.
    const target = moved < 0 ? element.parentElement! : element
    const animation = target.animate([{ translate: `0 ${moved}px` }, { translate: '0 0' }], {
      duration: milliseconds(style.getPropertyValue('--mobile-motion-duration')),
      easing: style.getPropertyValue('--mobile-motion-ease').trim(),
    })
    glide.current = { animation, distance: moved }
  }, [element, viewportHeight, viewportOffsetTop])
}
