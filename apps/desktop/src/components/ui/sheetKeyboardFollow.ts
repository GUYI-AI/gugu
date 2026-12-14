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
 * owner of where the sheet ends up; this only draws the way down as the keyboard falls: the distance the box was moved is
 * put back on `translate` and played down to zero over the phone motion (`--mobile-motion-duration` / `--mobile-motion-ease`, a decelerating curve).
 * ❌ No transition of top / height (a second mover nobody knows the landing of, see check-panel-motion).
 * The entrance slides a fixed distance — the sheet's height when it opened (`--gg-sheet-enter-from`, read by
 * gg-sheet-slide-up) — so a keyboard rising mid-entrance does not re-base a `translateY(100%)` on the new height. A
 * keyboard that rises mid-entrance ends the entrance: what is left of the slide lies below the WebView's new end, where
 * nothing is drawn (#5494 diagE2-newgroup: 20.6 px of slide left when the viewport ended at 416, the buttons cut off).
 */
export function useSheetKeyboardFollow(element: HTMLElement | null, viewport: PhoneViewport | null) {
  const glide = useRef<{ animation: Animation; distance: number } | null>(null)
  const laidOutTop = useRef<number | null>(null)
  const laidOutEnd = useRef<number | null>(null)
  // A popup exists only while its sheet is open; the viewport has a height only in the phone shell (usePhoneViewport).
  const viewportHeight = viewport?.viewportHeight ?? null
  const viewportOffsetTop = viewport?.viewportOffsetTop ?? 0
  useLayoutEffect(() => {
    if (!element || viewportHeight === null) {
      glide.current?.animation.cancel()
      glide.current = null
      laidOutTop.current = null
      laidOutEnd.current = null
      return
    }
    const top = viewportOffsetTop + element.offsetTop
    const previous = laidOutTop.current
    laidOutTop.current = top
    const end = viewportOffsetTop + viewportHeight
    const risen = laidOutEnd.current !== null && end < laidOutEnd.current
    laidOutEnd.current = end
    if (risen) {
      for (const entrance of element.getAnimations()) {
        if ((entrance as CSSAnimation).animationName === 'gg-sheet-slide-up') entrance.finish()
      }
    }
    if (previous === null) {
      element.style.setProperty('--gg-sheet-enter-from', `${element.offsetHeight}px`)
      return
    }
    // A reversal may change targets. Carry just the unfinished, eased travel, not the popup's entrance transform.
    const prior = glide.current
    const remaining = prior ? prior.distance * (1 - (prior.animation.effect?.getComputedTiming().progress ?? 1)) : 0
    prior?.animation.cancel()
    const moved = previous + remaining - top
    glide.current = null
    // A rising keyboard has already ended the WebView at its final top: the card's old place is below the WebView and
    // cannot be drawn, so a glide up from there shows the card cut off or not at all (#7178 newgroup2 F77–81). The card
    // lands, as the conversation composer does, and the keyboard rises under it. A falling keyboard grows the WebView
    // first, so the card can be drawn where it was and glides down; the layer moves with it so no scrim shows below.
    if (moved >= 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const style = getComputedStyle(element)
    const animation = element.parentElement!.animate([{ translate: `0 ${moved}px` }, { translate: '0 0' }], {
      duration: milliseconds(style.getPropertyValue('--mobile-motion-duration')),
      easing: style.getPropertyValue('--mobile-motion-ease').trim(),
    })
    glide.current = { animation, distance: moved }
  }, [element, viewportHeight, viewportOffsetTop])
}
