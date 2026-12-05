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
  /** Animations stopped because the window is not seen, with the playback rate each one goes back to. */
  held: Map<Animation, number>
  /** Surfaces hidden with content-visibility:hidden, each with the animations it stopped (holdHiddenSurfaces). */
  surfaces: Map<Element, Map<Animation, number>>
}

// Retained surfaces and blocks moved to their own window use the document that owns them.
const windows = new WeakMap<Document, WindowVisibility>()

/**
 * @@@window-pause-by-animation — a window nobody sees stops its motion on the animations themselves: every one of the
 * document's animations (CSS animations, transitions and scripted ones; shadow trees are not part of a document's
 * animations, and no host document of ours has one) is set to playback
 * rate 0 and gets its own rate back when the window is seen again. Time stands still for it, so it resumes where it
 * was (a loop resumes on the shared beat), and it asks for no frames meanwhile.
 *
 * ❌ An inherited custom property on <html> read by `animation-play-state` (what this was): changing it re-styles every
 * element of the document, once when the window hides and once more, in front of the user, when it comes back
 * (22k elements on an 18k-node page).
 * ❌ `animation.pause()` / `.play()`: after either, Chromium ignores `animation-play-state` for that animation, so the
 * surface pause in animation-visibility.css would stop reaching it. The playback rate leaves that alone.
 */
function holdAnimations(doc: Document, state: WindowVisibility, hold: boolean): void {
  if (!hold) return releaseHeld(state.held)
  for (const animation of doc.getAnimations?.() ?? []) {
    // Only what is moving: a finished animation would start counting as running at rate 0.
    if (animation.playState !== 'running' || animation.playbackRate === 0 || state.held.has(animation)) continue
    state.held.set(animation, animation.playbackRate)
    animation.playbackRate = 0
  }
}

/** Holds by playback rate whatever is running under `element`, adding each to `held` with the rate it goes back to. */
function holdUnder(element: Element, held: Map<Animation, number>): void {
  for (const animation of element.getAnimations({ subtree: true })) {
    if (animation.playState !== 'running' || animation.playbackRate === 0) continue
    held.set(animation, animation.playbackRate)
    animation.playbackRate = 0
  }
}

/**
 * @@@hidden-surface-hold - a surface hidden with content-visibility:hidden (a retained surface, lib/retainedSurface.ts in
 * the desktop app) is never re-styled, so no CSS can stop motion inside it: a loop left running there has nothing
 * painted, is ticked on the main thread every frame and re-styles every animated element with it (a private chat's
 * running turn behind the group being read kept an idle window at ~90 style passes a second). So the moment a surface
 * hides, whatever runs inside it is held by its playback rate, which needs no style pass, and gets its rate back when the
 * surface shows (a loop back on the shared beat). Surfaces hide by inline style, written in many places; one observer of
 * the document's inline styles sees every one of them.
 */
function holdHiddenSurfaces(doc: Document, state: WindowVisibility): void {
  const Observer = doc.defaultView?.MutationObserver
  if (!Observer) return
  new Observer((records) => {
    for (const [surface] of state.surfaces) if (!surface.isConnected) state.surfaces.delete(surface)
    for (const { target } of records) {
      const hidden = (target as HTMLElement).style?.contentVisibility === 'hidden'
      const held = state.surfaces.get(target as Element)
      if (hidden && !held) {
        const stopped = new Map<Animation, number>()
        state.surfaces.set(target as Element, stopped)
        holdUnder(target as Element, stopped)
      } else if (!hidden && held) {
        state.surfaces.delete(target as Element)
        releaseHeld(held)
        // Shown in a window nobody sees: what it gave back is held with the window's.
        if (!isAnimationWindowVisible(doc)) holdAnimations(doc, state, true)
      }
    }
  }).observe(doc.documentElement, { attributes: true, attributeFilter: ['style'], subtree: true })
}

/** Gives each held animation its playback rate back. */
function releaseHeld(held: Map<Animation, number>): void {
  for (const [animation, rate] of held) {
    animation.playbackRate = rate
    // A loop stood still while the document clock ran on: back on the shared beat, with what starts after it.
    // ❌ one removed meanwhile (idle): a time written to it would bring it back, paused.
    if (animation.playState !== 'idle' && animation.effect?.getComputedTiming().iterations === Infinity && animation.timeline?.currentTime != null) animation.currentTime = animation.timeline.currentTime
  }
  held.clear()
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
  const state: WindowVisibility = { seen: true, listeners: new Set(), viewports: new Map(), held: new Map(), surfaces: new Map() }
  windows.set(doc, state)
  const sync = () => {
    holdAnimations(doc, state, !isAnimationWindowVisible(doc))
    // The window gave back what it held, some of it inside surfaces still hidden: those stay held.
    if (isAnimationWindowVisible(doc)) for (const [surface, held] of state.surfaces) holdUnder(surface, held)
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
    if (!isAnimationWindowVisible(doc)) holdAnimations(doc, state, true)
    else if (event.type === 'animationstart') joinSharedBeat(event as AnimationEvent)
  }
  doc.addEventListener('animationstart', begun, true)
  doc.addEventListener('transitionrun', begun, true)
  holdHiddenSurfaces(doc, state)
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

/** Removes CSS motion inside `element` while it is off screen or its window is unseen (animation-visibility.css,
 *  data-animation-off; retained surfaces pause instead). It starts removed, so motion that never reaches the viewport
 *  never exists. */
export function stopAnimationsOffscreen(element: HTMLElement, rootMargin?: string): () => void {
  // @@@skipped-subtree-hold - the attribute removes motion through the style pass, which never reaches a subtree that
  // content-visibility skips: a row of content-visibility:auto scrolled away (a contacts row's agent avatar). So what is
  // running as it goes off is also held by its playback rate (as a hidden surface's is, @@@hidden-surface-hold), and gets
  // it back on return; a loop the attribute did remove is idle by then, and stays gone.
  const held = new Map<Animation, number>()
  let isOff = true
  const off = (stop: boolean) => {
    if (stop === isOff) return
    isOff = stop
    if (stop) {
      // Asked before the attribute dirties the subtree: the style is clean here, so this resolves nothing.
      holdUnder(element, held)
      element.setAttribute('data-animation-off', '')
      return
    }
    element.removeAttribute('data-animation-off')
    releaseHeld(held)
  }
  // Starts removed without asking for animations: nothing under a fresh element has started yet.
  element.setAttribute('data-animation-off', '')
  const stop = observeAnimationViewport(element, (visible) => off(!visible), rootMargin)
  return () => { stop(); element.removeAttribute('data-animation-off') }
}
