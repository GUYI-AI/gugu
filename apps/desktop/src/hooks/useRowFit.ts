import { useLayoutEffect, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'

/**
 * One row that never wraps: show as many items as fit, the rest go into a trailing +N.
 * Items past the returned count stay rendered (hidden, absolutely placed) only so they can be measured.
 * All of them fit ⇒ no +N; otherwise leave room for the +N and keep at least one item.
 */
function fitCount(width: number, items: readonly number[], more: number, gap: number): number {
  if (items.reduce((sum, item) => sum + item + gap, -gap) <= width) return items.length
  let used = more
  for (let i = 0; i < items.length; i++) {
    used += items[i]! + gap
    if (used > width) return Math.max(1, i)
  }
  return items.length
}

/**
 * Render the widest possible prefix first, then remove one item at a time until
 * that prefix and its actual overflow label fit. Proportional digits make +N
 * widths non-monotonic: adding an item can turn a narrow +11 into a wider +10.
 * Never grow again during this pass. Every failed measurement removes an item,
 * so the pass takes at most maximum measurements and keeps the largest valid
 * prefix it examined. The one-item minimum also applies while hidden.
 */
function settleRowFit(maximum: number, showAndMeasure: (visible: number) => number): number {
  for (let visible = maximum; visible > 0; visible -= 1) {
    const fitting = showAndMeasure(visible)
    if (fitting >= visible || visible <= 1) return visible
  }
  return 0
}

/**
 * How many of the row's items to show. `box` is the row (its width is the room); `items` and `more` select, inside it,
 * every item and the +N; `key` changes when the items do.
 */
export function useRowFit(box: RefObject<HTMLElement | null>, { items, more, gap }: { items: string; more: string; gap: number }, key: string): number {
  // A changed set of items keeps the last count until its own fit lands (the observer reports every newly observed element
  // at once). Showing a changed set whole for that render emptied the +N, unmounting whatever it had open.
  const [fitted, setFitted] = useState(Number.POSITIVE_INFINITY)
  // @@@measure-after-layout - sizes are read only in the ResizeObserver callback, after the frame's own layout: reading
  // them in a layout effect forced a synchronous layout of everything the commit had just written (a freshly opened
  // chat's rows), once per parent render. In the callback only the row is dirty after its own update, so fitting again
  // with the +N in place lays out just the row, and the fitted row lands in the same frame.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const shown = [...el.querySelectorAll<HTMLElement>(items)]
    const fit = (moreWidth = el.querySelector<HTMLElement>(more)?.offsetWidth ?? 0) => fitCount(el.clientWidth, shown.map(item => item.offsetWidth), moreWidth, gap)
    const observer = new ResizeObserver(() => {
      // Without the +N, this is an upper bound. Test each smaller prefix
      // with its real +N; a narrower +11 must not send us back to +10.
      settleRowFit(fit(0), (visible) => {
        flushSync(() => setFitted(visible))
        return fit()
      })
    })
    observer.observe(el)
    shown.forEach(item => observer.observe(item))
    return () => observer.disconnect()
  }, [box, items, more, gap, key])
  return fitted
}
