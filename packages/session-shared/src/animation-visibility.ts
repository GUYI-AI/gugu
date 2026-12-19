import { SHARED_BEAT_ANIMATIONS } from './running-glyph'

/** Desktop keeps backgroundThrottling disabled; the host reports minimize/tray visibility. */
export const ANIMATION_WINDOW_SEEN_EVENT = '__window_seen'

type Viewport = {
  observer: IntersectionObserver | null
  changed: Map<Element, (visible?: boolean) => void>
}

type WindowVisibility = {
  seen: boolean
  listeners: Set<() => void>
  viewports: Map<string, Viewport>
}

// Retained surfaces and blocks moved to their own window use the document that owns them.
const windows = new WeakMap<Document, WindowVisibility>()
const parked = new WeakSet<Element>()
const held = new WeakMap<Animation, number>()

// Only windows and parked surfaces hold clocks. Viewport exits remove CSS animations on
// watched elements. CSS transitions survive that rule and must be free to finish.
function motionFor(element: Element, inViewport = true): 'play' | 'hold' | 'off' {
  for (let node: Element | null = element; node; node = node.parentElement)
    if (parked.has(node)) return 'hold'
  return inViewport && isAnimationWindowVisible(element.ownerDocument) ? 'play' : 'off'
}

export function holdAnimations(host: HTMLElement, hold: boolean): void {
  if (hold) parked.add(host)
  else parked.delete(host)
  syncMotion(host, listen(host.ownerDocument))
}

// Reapply each watched element's last intersection before deciding which live clocks can move.
function syncMotion(root: Document | HTMLElement, state: WindowVisibility) {
  for (const viewport of state.viewports.values())
    for (const [element, update] of viewport.changed)
      if (root.contains(element)) update()
  syncClocks(root)
}

/**
 * @@@window-pause-by-animation — a hidden window or a parked surface holds its running animations at playback
 * rate 0. Showing it restores each rate and puts loops back on the shared beat.
 *
 * ❌ An inherited custom property on <html> read by `animation-play-state` (what this was): changing it re-styles every
 * element of the document, once when the window hides and once more, in front of the user, when it comes back
 * (22k elements on an 18k-node page).
 * ❌ `animation.pause()` / `.play()`: after either, Chromium ignores `animation-play-state` for that animation, so the
 * surface pause in animation-visibility.css would stop reaching it. The playback rate leaves that alone.
 */
function syncClocks(root: Document | Element): void {
  for (const animation of root.getAnimations?.({ subtree: true }) ?? []) {
    const target = (animation.effect as KeyframeEffect | null)?.target
    if (!target) continue
    if (motionFor(target) !== 'play') {
      // Changing the rate of a finished animation would make it count as running.
      if (animation.playState === 'running' && animation.playbackRate !== 0) {
        held.set(animation, animation.playbackRate)
        animation.playbackRate = 0
      }
      continue
    }
    const rate = held.get(animation)
    if (rate === undefined) continue
    held.delete(animation)
    animation.playbackRate = rate
    // A loop stood still while the document clock ran on. Bring it back onto the shared beat.
    const now = animation.timeline?.currentTime
    if (now != null && animation.effect?.getComputedTiming().iterations === Infinity) animation.currentTime = now
  }
}

/**
 * @@@shared-beat - the stepped loops (running-glyph.ts names them) run on the document clock, so they change on one shared
 * beat: a frame per beat however many are on screen, where independent clocks would each add their own. It is set the
 * moment the loop starts, wherever it was created (a mount, a row coming back into view, a removed animation put back):
 * joining from each component's own mount path missed some (running glyphs started 60-95 s into the page sat at their own
 * phases, 15 changes a second instead of 4). Stepping the clock with `currentTime` leaves `animation-play-state` in charge
 * of pausing, which `startTime` would take over.
 */
function joinSharedBeat(event: AnimationEvent): void {
  // By name only. ❌ Asking each animation that starts whether it loops: a streamed reply starts a fade per letter, and
  // reading their computed style forced a style recalculation for each (74 in 5 s of a reply streaming in), as asking
  // for their animations had forced a document-wide animation update (seconds with 1,180 words at once).
  if (!SHARED_BEAT_ANIMATIONS.has(event.animationName)) return
  const target = event.target as Element
  // A ::before / ::after loop is the element's animation with that pseudo-element (subtree lists them).
  for (const animation of target.getAnimations?.({ subtree: true }) ?? []) {
    const effect = animation.effect as KeyframeEffect | null
    if (effect?.target !== target || (effect.pseudoElement ?? '') !== event.pseudoElement) continue
    if ((animation as CSSAnimation).animationName !== event.animationName || effect.getComputedTiming().iterations !== Infinity) continue
    const now = animation.timeline?.currentTime
    if (now != null) animation.currentTime = now
  }
}

function listen(doc: Document): WindowVisibility {
  const existing = windows.get(doc)
  if (existing) return existing
  const state: WindowVisibility = { seen: true, listeners: new Set(), viewports: new Map() }
  windows.set(doc, state)
  const sync = () => {
    syncMotion(doc, state)
    for (const changed of state.listeners) changed()
  }
  doc.addEventListener('visibilitychange', sync)
  doc.defaultView?.addEventListener(ANIMATION_WINDOW_SEEN_EVENT, (event) => {
    state.seen = (event as CustomEvent<boolean>).detail
    sync()
  })
  // A new animation inherits the current visibility of its target.
  const begun = (event: Event) => {
    const target = event.target as Element
    if (motionFor(target) !== 'play') syncClocks(target)
    else if (event.type === 'animationstart') joinSharedBeat(event as AnimationEvent)
  }
  doc.addEventListener('animationstart', begun, true)
  doc.addEventListener('transitionrun', begun, true)
  if (doc.hidden) sync()
  return state
}

export function isAnimationWindowVisible(doc: Document = document): boolean {
  const state = listen(doc)
  return !doc.hidden && state.seen
}

export function subscribeAnimationWindowVisibility(changed: () => void, doc: Document = document): () => void {
  const state = listen(doc)
  state.listeners.add(changed)
  return () => { state.listeners.delete(changed) }
}

/** One observer per owning document and margin. */
function watchViewport(element: HTMLElement, changed: (visible: boolean) => void, rootMargin = '0px'): () => void {
  const doc = element.ownerDocument
  const state = listen(doc)
  const Observer = doc.defaultView?.IntersectionObserver
  let viewport = state.viewports.get(rootMargin)
  if (!viewport) {
    const callbacks = new Map<Element, (visible?: boolean) => void>()
    viewport = {
      changed: callbacks,
      observer: Observer ? new Observer((entries) => {
        for (const entry of entries) callbacks.get(entry.target)?.(entry.isIntersecting)
      }, { rootMargin }) : null,
    }
    state.viewports.set(rootMargin, viewport)
  }
  // Without IO, preserve the existing on-screen assumption, while still honoring window hide.
  let inViewport = !Observer
  const update = (visible = inViewport) => {
    inViewport = visible
    changed(visible)
  }
  viewport.changed.set(element, update)
  viewport.observer?.observe(element)
  if (!viewport.observer) update()
  return () => {
    viewport.changed.delete(element)
    viewport.observer?.unobserve(element)
  }
}

export function observeAnimationViewport(element: HTMLElement, changed: (visible: boolean) => void, rootMargin?: string): () => void {
  return watchViewport(element, visible => changed(motionFor(element, visible) === 'play'), rootMargin)
}

/** Remove offscreen motion, including before the first intersection. A parked page holds its clocks instead. */
export function stopAnimationsOffscreen(element: HTMLElement, rootMargin?: string, shown = true): () => void {
  const update = (intersects: boolean) => {
    element.toggleAttribute('data-animation-off', motionFor(element, intersects && shown) === 'off')
  }
  update(false)
  const stop = watchViewport(element, update, rootMargin)
  return () => {
    stop()
    element.removeAttribute('data-animation-off')
  }
}
