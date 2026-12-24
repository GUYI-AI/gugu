import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { refreshShown } from '@/lib/replica'
import './pull-to-refresh.css'

/** How far the page has to be pulled open (half of the finger's travel) before letting go reads again. */
const ARMED = 48
const REACH = 96
/** A read still retrying after this long is said to have failed; it carries on by itself. */
const PATIENCE_MS = 15_000
const FAILED_MS = 1_200

type Phase = 'idle' | 'pulling' | 'reading' | 'failed'

/** Something between the finger and the page is scrolled down: the finger scrolls that back first. */
function scrolled(target: EventTarget | null, page: Element): boolean {
  for (let node = target instanceof Element ? target : null; node; node = node === page ? null : node.parentElement) {
    if (node.scrollTop > 0) return true
  }
  return false
}

/**
 * @@@pull-to-refresh The first child of a phone page's scroll container: pulled down from its top, everything on screen is
 * read again (lib/replica `refreshShown`). It takes no room until pulled. Sideways moves are left to the tab pager.
 */
export function PullToRefresh() {
  const { t } = useTranslation('common')
  const self = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState<Phase>('idle')

  useEffect(() => {
    const own = self.current
    const page = own?.parentElement
    if (!own || !page) return
    let start: { x: number; y: number } | null = null
    let height = 0
    let busy = false
    let gone = false
    let timer: number | undefined
    // The height follows the finger: written to the element, not through a render per touch move.
    const show = (next: Phase, to: number) => { height = to; own.style.height = `${to}px`; if (!gone) setPhase(next) }
    // Closing snaps the height and glides what is under it up with a transform: no layout per frame.
    const snap = (next: Phase, to: number) => {
      const by = height - to
      show(next, to)
      if (by <= 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      for (const under of page.children) {
        if (under !== own) under.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { duration: 160, easing: 'ease-out' })
      }
    }
    const settle = () => { busy = false; snap('idle', 0) }

    const read = async () => {
      busy = true
      snap('reading', ARMED)
      const late = new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error('timeout')), PATIENCE_MS) })
      try {
        await Promise.race([refreshShown(), late])
        window.clearTimeout(timer)
        settle()
      } catch {
        // The readings say their own failure where they are; the pull only says it did not get anything new.
        window.clearTimeout(timer)
        show('failed', ARMED)
        timer = window.setTimeout(settle, FAILED_MS)
      }
    }

    const begin = (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined
      start = touch && !busy && !scrolled(event.target, page) ? { x: touch.clientX, y: touch.clientY } : null
    }
    const move = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!start || !touch) return
      const down = touch.clientY - start.y
      // The first move decides: down and mostly vertical is a pull, anything else is the page's or the pager's.
      if (!height && (down <= 0 || down <= Math.abs(touch.clientX - start.x) || !event.cancelable)) { start = null; return }
      if (event.cancelable) event.preventDefault()
      show('pulling', Math.max(0, Math.min(REACH, down / 2)))
    }
    const end = () => {
      if (!start) return
      start = null
      if (height >= ARMED) void read()
      else if (height) settle()
    }
    const cancel = () => { if (start && height) settle(); start = null }

    page.addEventListener('touchstart', begin, { passive: true })
    page.addEventListener('touchmove', move, { passive: false })
    page.addEventListener('touchend', end)
    page.addEventListener('touchcancel', cancel)
    return () => {
      gone = true
      window.clearTimeout(timer)
      page.removeEventListener('touchstart', begin)
      page.removeEventListener('touchmove', move)
      page.removeEventListener('touchend', end)
      page.removeEventListener('touchcancel', cancel)
    }
  }, [])

  return (
    <div ref={self} className="gg-pull" data-phase={phase} aria-live="polite">
      {phase === 'failed' ? <span>{t('staleRead.pullFailed')}</span> : null}
      {phase === 'pulling' || phase === 'reading'
        ? <LoadingIndicator size="inline" ariaLabel={phase === 'reading' ? t('staleRead.refreshing') : undefined} />
        : null}
    </div>
  )
}
