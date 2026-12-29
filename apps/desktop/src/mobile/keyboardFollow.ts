import { useLayoutEffect, useRef } from 'react'
import type { PhoneViewport } from './usePhoneViewport'

const itself = (element: HTMLElement) => element

/** A CSS time as milliseconds ("200ms", "0.2s"): a build rewrites 200ms as .2s. */
export function milliseconds(value: string): number {
  const time = value.trim()
  return time.endsWith('ms') ? parseFloat(time) : parseFloat(time) * 1000
}

/**
 * @@@keyboard-follow - The phone shell ends where the keyboard will end in one step (@@@keyboard-told-to-page): layout is
 * the one owner of where a box anchored to the bottom lands, and this only draws the way there. ❌ No transition of
 * top / height (a second mover nobody knows the landing of, see check-panel-motion).
 * A rising keyboard: the box lands, and the keyboard rises over the page below it, as it covers the composer.
 * A falling keyboard: the box would land at the bottom while the keyboard still covers it, so the distance it moved is
 * put back on `translate` and played down to zero with the keyboard's own duration and curve (the native shell reports
 * them; in a browser, the phone motion `--mobile-motion-duration` / `--mobile-motion-ease`). The WebView is never cut,
 * so what shows below the box on the way is the page.
 * `mover` is the element that is moved: the sheet moves its layer, so the popup's entrance transform stays its own.
 */
export function useKeyboardFollow(element: HTMLElement | null, viewport: PhoneViewport | null, mover: (element: HTMLElement) => HTMLElement | null = itself) {
  const glide = useRef<{ animation: Animation; distance: number } | null>(null)
  const laidOutTop = useRef<number | null>(null)
  // The viewport has a height only in the phone shell (usePhoneViewport).
  const viewportHeight = viewport?.viewportHeight ?? null
  const viewportOffsetTop = viewport?.viewportOffsetTop ?? 0
  const motion = viewport?.keyboardMotion ?? null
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
    if (previous === null) return
    // A reversal may change targets. Carry just the unfinished, eased travel, not the popup's entrance transform.
    const prior = glide.current
    const remaining = prior ? prior.distance * (1 - (prior.animation.effect?.getComputedTiming().progress ?? 1)) : 0
    prior?.animation.cancel()
    const moved = previous + remaining - top
    glide.current = null
    const moving = mover(element)
    if (moved >= 0 || !moving || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const style = getComputedStyle(element)
    const duration = motion ? motion.duration : milliseconds(style.getPropertyValue('--mobile-motion-duration'))
    if (duration <= 0) return
    const animation = moving.animate([{ translate: `0 ${moved}px` }, { translate: '0 0' }], {
      duration,
      easing: motion ? motion.easing : style.getPropertyValue('--mobile-motion-ease').trim(),
    })
    glide.current = { animation, distance: moved }
  }, [element, viewportHeight, viewportOffsetTop, motion, mover])
}
