import { useLayoutEffect, type RefObject } from 'react'

/** Fit whole emoji rows to the real phone keyboard slot, without observing the rows themselves. */
export function usePhoneEmojiRows(ref: RefObject<HTMLDivElement | null>, enabled: boolean, recentCount: number, allCount: number) {
  useLayoutEffect(() => {
    const grid = ref.current
    const panel = grid?.closest<HTMLElement>('[role="tabpanel"]')
    if (!enabled || !grid || !panel) return
    const rows = Math.ceil(recentCount / 9) + Math.ceil(allCount / 9)
    const measure = () => {
      if (!panel.clientHeight || !grid.clientWidth) return
      const style = getComputedStyle(panel)
      const available = panel.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
      const headings = [...grid.querySelectorAll('h3')].reduce((height, heading) => height + heading.offsetHeight, 0)
      const row = Math.max(32, Math.min(Math.floor(grid.clientWidth / 9), Math.floor((available - headings) / rows)))
      grid.style.setProperty('--phone-emoji-row-height', `${row}px`)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(panel)
    return () => observer.disconnect()
  }, [ref, enabled, recentCount, allCount])
}
