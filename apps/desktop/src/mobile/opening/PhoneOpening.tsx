import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/ui/Button'
import { brand } from '../../lib/brand'
import { clearOpening, openingPending } from '../../lib/opening-flag'
import { rendererLogger } from '../../lib/log'
import type { Opening } from './engine'
import './PhoneOpening.css'

const log = rendererLogger('mobile/opening')
/** Flight starts here and the whole piece ends about two seconds later. */
const ENTER_AT_MS = 3900
const STILL_MS = 1200
/** Whatever went wrong, the sign-in page is never covered longer than this. */
const GIVE_UP_MS = 12_000

/** Plays once over the sign-in page, which is already there underneath and is where the dots land. */
export function PhoneOpening() {
  const [show, setShow] = useState(() => {
    // The dots spell gugu and land on gugu's bird: a dressed build has neither.
    const { word, phoneArt } = brand()
    return openingPending() && word === 'gugu' && Boolean(phoneArt)
  })
  return show ? <OpeningLayer onEnd={() => setShow(false)} /> : null
}

function OpeningLayer({ onEnd }: { onEnd(): void }) {
  const { t } = useTranslation('main')
  const host = useRef<HTMLDivElement>(null)
  const engine = useRef<Opening | null>(null)
  const ended = useRef(onEnd)
  ended.current = onEnd
  const [leaving, setLeaving] = useState(false)
  const [drawn, setDrawn] = useState(false)
  const [skipped, setSkipped] = useState(false)

  useEffect(() => {
    let alive = true
    const timers: number[] = []
    const later = (ms: number, work: () => void) => { timers.push(window.setTimeout(work, ms)) }
    const end = () => {
      if (!alive) return
      clearOpening()
      ended.current()
    }
    const fail = (error: unknown) => {
      log.warn({ error: String(error) }, 'the opening screen could not be drawn')
      end()
    }
    later(GIVE_UP_MS, end)
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    void import('./engine').then(async ({ Opening, loadOpeningFont }) => {
      await loadOpeningFont()
      if (!alive) return
      const element = host.current!
      const landing = document.querySelector('.gugu-auth-phone-illustration')!.getBoundingClientRect()
      // Read before the first frame, while the layer still has its own ground.
      const ground = (getComputedStyle(element).backgroundColor.match(/[\d.]+/g) ?? []).slice(0, 3).map(part => Number(part) / 255)
      const opening = engine.current = new Opening(element, {
        width: element.clientWidth, height: element.clientHeight, dpr: window.devicePixelRatio,
        dark: document.documentElement.getAttribute('data-theme') === 'dark',
        reduced, landing, ground,
        onDrawn: () => setDrawn(true),
        onDone: () => { setLeaving(true); later(reduced ? 230 : 30, end) },
        onError: fail,
      })
      opening.start()
      later(reduced ? STILL_MS : ENTER_AT_MS, () => { setLeaving(true); opening.enter() })
    }).catch(fail)
    return () => {
      alive = false
      for (const timer of timers) window.clearTimeout(timer)
      engine.current?.stop()
      engine.current = null
    }
  }, [])

  const skip = () => {
    setLeaving(true)
    setSkipped(true)
    // Seen the moment it is skipped, even if the app is closed during the fade.
    clearOpening()
    engine.current?.stop(180)
    window.setTimeout(() => ended.current(), 200)
  }

  return (
    <div ref={host} className="gugu-opening" data-testid="phone-opening" data-drawn={drawn || skipped || undefined} data-leaving={leaving || undefined}>
      <Button type="button" variant="ghost" className="gugu-opening-skip" onClick={skip}>{t('auth.openingSkip')}</Button>
    </div>
  )
}
