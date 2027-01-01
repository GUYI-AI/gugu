import { animate } from 'framer-motion'
import { flushSync } from 'react-dom'
import { isSheetOpen } from '../components/ui/sheetStack'
import { completesPhoneBack, GestureVelocity } from './gestureVelocity'
import { skipMobileTransition } from './navigateMobile'
import type { PhoneBackLayer } from './phoneBackLayer'

export type PhoneChatMotionState = {
  shown: boolean; covered: boolean; enabled: boolean; place: string | null; onBack: () => void
  /** Open over the page: back is its own (@@@phone-back-layer). */
  over: PhoneBackLayer | null
}
/** The way in is stiffer than the way back and the gestures, at the same damping ratio: the text is readable sooner. */
const SPRING = { stiffness: 320, damping: 34 }, ENTRY_SPRING = { stiffness: 480, damping: 41.6 }
const NATIVE_BACK_PROGRESS_EVENT = 'gugu:native-back-progress', NATIVE_BACK_EVENT = 'gugu:native-back'

/** One interaction drives the existing page and its actual root underneath (the list pages and their tab bar); no copied chat tree. */
export function installPhoneChatMotion(page: HTMLElement, underlay: () => HTMLElement[], dim: HTMLElement,
  state: () => PhoneChatMotionState, ios: boolean) {
  let controls: { stop(): void } | undefined
  let generation = 0
  let nativeGesture = false
  let distance = 0, finishing = false
  /** The page is on its way in. A topic closed on it meanwhile does not put it in its place at once: it arrives as it was going to. */
  let entering = false
  let wide = 0, pageTop = ''
  /** What this gesture moves instead of the page. */
  let held: PhoneBackLayer | null = null
  let touch: { id: number; x: number; y: number; moved: boolean; velocity: GestureVelocity } | null = null
  const clear = () => !isSheetOpen() && document.visibilityState !== 'hidden'
  const canBack = () => state().shown && state().enabled && clear()
  /** It closes onto the page, so it goes first wherever the page itself would go back to (`enabled`). */
  const over = () => { const { shown, covered, over: layer } = state(); return shown && !covered && clear() ? layer : null }
  const width = () => page.offsetWidth || page.parentElement?.clientWidth || window.innerWidth
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const stop = () => { generation++; controls?.stop(); controls = undefined; entering = false }
  /** The gesture has nothing any more: what it held goes back up. */
  const drop = () => { nativeGesture = false; touch = null; held?.follow(null); held = null }
  /** The page in its place. */
  const rest = () => {
    stop(); finishing = false; distance = 0
    for (const element of [page, dim, ...underlay()]) element.removeAttribute('data-sliding')
    for (const property of ['border-radius', 'opacity']) page.style.removeProperty(property)
    if (state().shown) page.style.removeProperty('transform')
    else page.style.transform = 'scale(0)'
    for (const element of underlay()) element.style.removeProperty('transform')
    dim.style.removeProperty('opacity'); dim.style.removeProperty('display')
  }
  const reset = () => { drop(); rest() }
  const arrive = () => { if (!entering || !state().shown) rest() }
  /** Everything a slide reads and sets once. After this a step only moves boxes that are layers of their own (`data-sliding`). */
  const begin = () => {
    // @@@fixed-origin - A transform makes the page its fixed descendants' containing block: a page from the chat's right
    // slot (rightPanelMobilePage) places itself from where this page starts on screen, not from the screen's top. Written
    // only when that place is another one: everything on the page inherits it, so each write has all of it styled again.
    const top = `${page.getBoundingClientRect().top}px`
    if (top !== pageTop) { pageTop = top; page.style.setProperty('--phone-page-top', top) }
    for (const element of [page, dim, ...underlay()]) element.setAttribute('data-sliding', '')
  }
  const backdrop = (x: number, opacity: number) => {
    for (const element of underlay()) element.style.transform = `translateX(${x}px)`
    dim.style.display = 'block'; dim.style.opacity = String(opacity)
  }
  const paintSlide = (x: number) => {
    if (!page.hasAttribute('data-sliding')) begin()
    distance = x
    page.style.transform = `translateX(${x}px)`
    page.style.opacity = '1'; page.style.borderRadius = '0'
    const ratio = Math.max(0, Math.min(1, x / wide))
    backdrop(-0.3 * wide * (1 - ratio), 1 - ratio)
  }
  const spring = (from: number, to: number, paint: (value: number) => void, done: () => void, velocity = 0, shape = SPRING) => {
    stop()
    const ownGeneration = generation
    if (reduced()) { done(); return }
    controls = animate(from, to, { type: 'spring', ...shape, velocity,
      restDelta: 0.001, restSpeed: 0.01, onUpdate: paint,
      onComplete: () => { if (generation === ownGeneration) { controls = undefined; done() } },
    })
  }
  const commit = (place: string | null) => {
    if (canBack() && state().place === place) flushSync(state().onBack)
    reset()
  }
  const slideBack = (velocity = 0) => {
    const place = state().place, end = width()
    finishing = true; wide = end
    // The page is gone once less than a pixel of it is left on screen: leave then, ❌ after the spring's sub-pixel tail
    // settles. Waiting for rest kept the list on screen without its tab bar for ~0.5 s on every back (owner 12-05).
    spring(distance, end, (x) => { if (x < end - 1) paintSlide(x); else commit(place) }, () => commit(place), velocity)
  }
  /** A gesture begins: what it moves, and how long its way is. */
  const take = () => { skipMobileTransition(); held = over(); wide = width(); if (held) arrive(); else stop() }
  /** One step of it, `x` px on its way. With reduced motion nothing moves; a drawer is held all the same, so no finger has it. */
  const pull = (x: number) => {
    if (held) held.follow(reduced() ? 0 : x)
    else if (!reduced()) paintSlide(x)
  }
  const letGo = (velocity = 0) => {
    if (held) { drop(); return }
    nativeGesture = false
    spring(distance, 0, paintSlide, rest, velocity)
  }
  const closeOver = (layer: PhoneBackLayer) => { held = null; drop(); arrive(); layer.close() }
  /** The page is what goes, on its way out or under the finger: a conversation that comes behind its topic meanwhile changes nothing. */
  const pageGoes = () => canBack() && (finishing || (nativeGesture && !held))
  const back = () => {
    const layer = pageGoes() ? null : over()
    if (layer) { skipMobileTransition(); closeOver(layer); return true }
    if (!canBack()) return false
    if (finishing) return true
    skipMobileTransition()
    if (held) drop()
    slideBack()
    return true
  }
  const nativeProgress = (event: Event) => {
    const data = (event as CustomEvent<{ phase?: string; progress?: number }>).detail
    if (!data) return
    if (data.phase === 'cancelled') {
      if (nativeGesture && !finishing) letGo()
      return
    }
    if (finishing || !(over() || canBack()) || typeof data.progress !== 'number' || !Number.isFinite(data.progress)) return
    if (data.phase === 'started') { drop(); take(); if (!held) rest(); nativeGesture = true }
    if (!nativeGesture || (data.phase !== 'started' && data.phase !== 'progressed')) return
    // Either system edge pulls the page the way it came in: back always leaves to the right, as the button does.
    pull(wide * Math.max(0, Math.min(1, data.progress)))
  }
  /** The gesture was completed, and the shell gave that back to something that came over the page meanwhile (a sheet). */
  const nativeBack = () => queueMicrotask(() => { if (nativeGesture && !finishing) letGo() })
  const startTouch = (event: TouchEvent) => {
    if (finishing || !(over() || canBack()) || event.touches.length !== 1) return
    const point = event.touches[0], x = point.clientX - page.getBoundingClientRect().left
    const selection = window.getSelection()
    if (x < 0 || x > 24 || (selection && !selection.isCollapsed)) return
    if ((event.target as Element).closest('input, textarea, [contenteditable="true"]')) return
    const velocity = new GestureVelocity(); velocity.add(point.clientX, point.clientY, event.timeStamp)
    touch = { id: point.identifier, x: point.clientX, y: point.clientY, moved: false, velocity }
  }
  const moveTouch = (event: TouchEvent) => {
    if (!touch) return
    const point = Array.from(event.touches).find(item => item.identifier === touch!.id)
    if (!point || event.touches.length !== 1 || !(over() || canBack())) { reset(); return }
    const dx = point.clientX - touch.x, dy = point.clientY - touch.y
    if (!touch.moved && Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) { touch = null; return }
    if (!touch.moved && (dx <= 8 || dx <= Math.abs(dy))) return
    if (!event.cancelable) { reset(); return }
    event.preventDefault()
    if (!touch.moved) { take(); touch.moved = true; nativeGesture = false }
    touch.velocity.add(point.clientX, point.clientY, event.timeStamp)
    pull(Math.max(0, Math.min(wide, dx)))
  }
  const endTouch = (event: TouchEvent) => {
    const drag = touch, point = Array.from(event.changedTouches).find(item => item.identifier === drag?.id)
    if (!drag || !point) return // another finger's
    touch = null
    if (!drag.moved) return
    if (event.cancelable) event.preventDefault()
    drag.velocity.add(point.clientX, point.clientY, event.timeStamp)
    const velocity = drag.velocity.read().x
    const completes = completesPhoneBack(Math.max(0, point.clientX - drag.x), wide, velocity)
    if (completes && held && over()) closeOver(held)
    else if (completes && !held && canBack()) slideBack(velocity)
    else letGo(velocity)
  }
  const cancelTouch = () => { if (touch?.moved) letGo(); touch = null }
  const hidden = () => { if (document.visibilityState === 'hidden') reset() }
  window.addEventListener(NATIVE_BACK_PROGRESS_EVENT, nativeProgress)
  window.addEventListener(NATIVE_BACK_EVENT, nativeBack)
  window.addEventListener('resize', reset)
  document.addEventListener('visibilitychange', hidden)
  if (ios) {
    page.addEventListener('touchstart', startTouch, { passive: true })
    page.addEventListener('touchmove', moveTouch, { passive: false })
    page.addEventListener('touchend', endTouch, { passive: false })
    page.addEventListener('touchcancel', cancelTouch)
  }
  return {
    back,
    /** The page is another conversation's, or it is shown or left without a move of its own. */
    placed() { drop(); arrive() },
    open() {
      if (!canBack()) return
      reset(); skipMobileTransition()
      wide = width()
      if (!reduced()) paintSlide(wide)
      spring(wide, 0, paintSlide, rest, 0, ENTRY_SPRING)
      entering = controls !== undefined
    },
    destroy() {
      reset()
      window.removeEventListener(NATIVE_BACK_PROGRESS_EVENT, nativeProgress)
      window.removeEventListener(NATIVE_BACK_EVENT, nativeBack)
      window.removeEventListener('resize', reset)
      document.removeEventListener('visibilitychange', hidden)
      page.removeEventListener('touchstart', startTouch); page.removeEventListener('touchmove', moveTouch)
      page.removeEventListener('touchend', endTouch); page.removeEventListener('touchcancel', cancelTouch)
    },
  }
}
