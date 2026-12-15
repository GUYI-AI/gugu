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
const held = new WeakMap<Document | HTMLElement, Map<Animation, number>>()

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
export function holdAnimations(root: Document | HTMLElement, hold: boolean): void {
  const rates = held.get(root)
  if (!hold) {
    if (!rates) return
    for (const [animation, rate] of rates) {
      animation.playbackRate = rate
      // A loop stood still while the document clock ran on: back on the shared beat, with what starts after it.
      // ❌ one removed meanwhile (idle): a time written to it would bring it back, paused.
      if (animation.playState !== 'idle' && animation.effect?.getComputedTiming().iterations === Infinity && animation.timeline?.currentTime != null) animation.currentTime = animation.timeline.currentTime
    }
    held.delete(root)
    return
  }
  const stopped = rates ?? new Map<Animation, number>()
  for (const animation of root.getAnimations?.({ subtree: true }) ?? []) {
    // Only what is moving: a finished animation would start counting as running at rate 0.
    if (animation.playState !== 'running' || animation.playbackRate === 0 || stopped.has(animation)) continue
    stopped.set(animation, animation.playbackRate)
    animation.playbackRate = 0
  }
  if (stopped.size) held.set(root, stopped)
}

/**
 * @@@shared-beat - every looping CSS animation runs on the document clock, so stepped motion changes on one shared beat:
 * a frame per beat however many are on screen, where independent clocks would each add their own. It is set the moment
 * the loop starts, for every loop of the document, wherever it was created (a mount, a row coming back into view, a
 * removed animation put back): joining from each component's own mount path missed some (running glyphs
 * started 60-95 s into the page sat at their own phases, 15 changes a second instead of 4). Stepping the clock with
 * `currentTime` leaves `animation-play-state` in charge of pausing, which `startTime` would take over.
 */
function joinSharedBeat(event: AnimationEvent): void {
  const target = event.target as Element
  // Only a loop has a beat to join. Asking for animations costs a document-wide animation update per call (~20 ms
  // with a reply's 1,180 words fading in, so seconds when they all start at once); the computed style says loop or not.
  if (!getComputedStyle(target, event.pseudoElement || null).animationIterationCount.includes('infinite')) return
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
    holdAnimations(doc, !isAnimationWindowVisible(doc))
    for (const changed of state.listeners) changed()
    for (const viewport of state.viewports.values())
      for (const changed of viewport.changed.values()) changed()
  }
  doc.addEventListener('visibilitychange', sync)
  doc.defaultView?.addEventListener(ANIMATION_WINDOW_SEEN_EVENT, (event) => {
    state.seen = (event as CustomEvent<boolean>).detail
    sync()
  })
  // Motion that begins while the window is not seen is held as it begins.
  const begun = (event: Event) => {
    if (!isAnimationWindowVisible(doc)) holdAnimations(doc, true)
    else if (event.type === 'animationstart') joinSharedBeat(event as AnimationEvent)
  }
  doc.addEventListener('animationstart', begun, true)
  doc.addEventListener('transitionrun', begun, true)
  sync()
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

/** One observer per owning document/margin; one callback combines window and viewport visibility. */
export function observeAnimationViewport(element: HTMLElement, changed: (visible: boolean) => void, rootMargin = '0px'): () => void {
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
    changed(visible && isAnimationWindowVisible(doc))
  }
  viewport.changed.set(element, update)
  viewport.observer?.observe(element)
  if (!viewport.observer) update()
  return () => {
    viewport.changed.delete(element)
    viewport.observer?.unobserve(element)
  }
}

// A viewport exit caused by parking arrives after the move. Its clocks are already held.
export function inHeldSurface(element: HTMLElement): boolean {
  for (let parent = element.parentElement; parent; parent = parent.parentElement)
    if (held.has(parent)) return true
  return false
}

/** Removes CSS motion inside `element` while it is off screen or its window is unseen (animation-visibility.css,
 *  data-animation-off; retained surfaces pause instead). It starts removed, so motion that never reaches the viewport
 *  never exists. */
export function stopAnimationsOffscreen(element: HTMLElement, rootMargin?: string): () => void {
  const off = (stop: boolean) => {
    if (stop) element.setAttribute('data-animation-off', '')
    else element.removeAttribute('data-animation-off')
  }
  off(true)
  const stop = observeAnimationViewport(element, (visible) => {
    if (!inHeldSurface(element)) off(!visible)
  }, rootMargin)
  return () => { stop(); element.removeAttribute('data-animation-off') }
}
