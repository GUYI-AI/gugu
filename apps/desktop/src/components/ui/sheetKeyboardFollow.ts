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
 * Translate the viewport with its lower surface, leaving the popup's entrance transform independent, and ❌ no transition of
 * top / height (a second mover nobody knows the landing of, see check-panel-motion).
 * The entrance slides a fixed distance — the sheet's height when it opened (`--gg-sheet-enter-from`, read by
 * gg-sheet-slide-up) — so a keyboard rising mid-entrance does not re-base a `translateY(100%)` on the new height.
 */
export function useSheetKeyboardFollow(element: HTMLElement | null, viewport: PhoneViewport | null) {
  const glide = useRef<Animation | null>(null)
  const laidOutTop = useRef<number | null>(null)
  // A popup exists only while its sheet is open; the viewport has a height only in the phone shell (usePhoneViewport).
  const viewportHeight = viewport?.viewportHeight ?? null
  const viewportOffsetTop = viewport?.viewportOffsetTop ?? 0
  useLayoutEffect(() => {
    if (!element || viewportHeight === null) {
      glide.current?.cancel()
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
    const layer = element.parentElement!
    // On a reversal carry only the unfinished displacement; stacking independent easings can move the wrong way.
    const remaining = glide.current?.playState === 'running' ? layer.getBoundingClientRect().top - viewportOffsetTop : 0
    glide.current?.cancel()
    const moved = previous + remaining - top
    if (moved === 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const style = getComputedStyle(element)
    glide.current = layer.animate([{ translate: `0 ${moved}px` }, { translate: '0 0' }], {
      duration: milliseconds(style.getPropertyValue('--mobile-motion-duration')),
      easing: style.getPropertyValue('--mobile-motion-ease').trim(),
    })
  }, [element, viewportHeight, viewportOffsetTop])
}
