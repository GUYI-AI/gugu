import { useEffect, useState, type RefObject } from 'react'

/** How long what scrolls an element must have stood still. */
const REST_MS = 150
/** Read a little ahead of the scroll. */
const AHEAD = '200px 0px'

/** When each scroller last moved. */
const movedAt = new WeakMap<Node, number>()
if (typeof document !== 'undefined') document.addEventListener('scroll', (event) => { movedAt.set(event.target as Node, Date.now()) }, { capture: true, passive: true })

/** How much longer until everything that scrolls this element has stood still for REST_MS. */
function untilRest(element: Element): number {
  let last = -Infinity
  for (let node: Node | null = element; node; node = node.parentNode) last = Math.max(last, movedAt.get(node) ?? -Infinity)
  return last + REST_MS - Date.now()
}

/**
 * On screen, or just outside it, and no longer being scrolled: what a list flung past would ask for is not asked. False
 * again once it is off screen, in a hidden list too.
 */
export function useSeenAtRest(ref: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = (): void => {
      const wait = untilRest(element)
      if (wait > 0) timer = setTimeout(settle, wait)
      else setSeen(true)
    }
    const observer = new IntersectionObserver((entries) => {
      clearTimeout(timer)
      if (entries[entries.length - 1]!.isIntersecting) settle()
      else setSeen(false)
    }, { scrollMargin: AHEAD })
    observer.observe(element)
    return () => { clearTimeout(timer); observer.disconnect(); setSeen(false) }
  }, [ref])
  return seen
}
