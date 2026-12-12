import { useCallback, useRef } from 'react'

/** Keep each index position while a portal or an asynchronously loaded page opens. */
export function usePanelScroll(key: string) {
  const positions = useRef(new Map<string, number>())
  return useCallback((element: HTMLDivElement | null) => {
    if (!element) return
    const target = positions.current.get(key) ?? 0
    let restoring = true
    const restore = () => { element.scrollTop = target; restoring = element.scrollTop !== target }
    const remember = () => { if (!restoring) positions.current.set(key, element.scrollTop) }
    const interact = () => { restoring = false }
    const observer = new MutationObserver(() => { if (restoring) restore() })
    observer.observe(element, { childList: true, subtree: true })
    restore()
    element.addEventListener('scroll', remember)
    // Capture the departing index before the destination can shrink the same scroll container.
    element.addEventListener('click', remember, true)
    element.addEventListener('wheel', interact, { passive: true })
    element.addEventListener('touchstart', interact, { passive: true })
    return () => {
      observer.disconnect()
      element.removeEventListener('scroll', remember)
      element.removeEventListener('click', remember, true)
      element.removeEventListener('wheel', interact)
      element.removeEventListener('touchstart', interact)
    }
  }, [key])
}
