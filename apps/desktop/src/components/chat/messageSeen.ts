/** Fine steps so a row taller than the view still reports while it scrolls; one 0.6 step never fires for it. */
export const MESSAGE_SEEN_THRESHOLDS: readonly number[] = Array.from({ length: 21 }, (_, step) => step / 20)

const SEEN_SHARE = 0.6

type SeenEntry = Pick<IntersectionObserverEntry, 'isIntersecting' | 'intersectionRatio' | 'intersectionRect' | 'rootBounds'>

/**
 * A message counts as seen once most of it is on screen, or, when it is taller than the view, once it fills
 * most of the view. Without the second half a reply longer than the screen is never read, and its unread
 * count survives the reader scrolling through all of it.
 */
export function messageSeen(entry: SeenEntry): boolean {
  if (!entry.isIntersecting) return false
  if (entry.intersectionRatio >= SEEN_SHARE) return true
  const view = entry.rootBounds?.height ?? 0
  return view > 0 && entry.intersectionRect.height >= view * SEEN_SHARE
}

/**
 * @@@seen-inset - the bottom dock floats over the end of the message list (ChatBottomDock): its cards (the composer) are
 * opaque, so a row behind them is inside the scroller and not on screen. A row is seen against the list less what the
 * cards cover; the running row above them has no background and covers nothing. One reading per scroller, again when
 * the scroller or the dock resizes; a dock in the column's flow (the phone picker) covers nothing.
 */
type Inset = { value: number; listeners: Set<() => void>; stop: () => void }
const insets = new WeakMap<HTMLElement, Inset>()

function coveredBottom(scroller: HTMLElement): number {
  const dock = scroller.closest('[data-chat-dock-column]')?.querySelector<HTMLElement>(':scope > [data-chat-bottom-dock]')
  const cards = dock && !dock.hasAttribute('data-phone-composer-flow') ? dock.lastElementChild : null
  if (!cards) return 0
  const view = scroller.getBoundingClientRect()
  return Math.max(0, Math.min(view.height, Math.round(view.bottom - cards.getBoundingClientRect().top)))
}

function watchInset(scroller: HTMLElement, changed: () => void): { value: () => number; stop: () => void } {
  let inset = insets.get(scroller)
  if (!inset) {
    const made: Inset = { value: coveredBottom(scroller), listeners: new Set(), stop: () => {} }
    const measure = () => {
      const value = coveredBottom(scroller)
      if (value === made.value) return
      made.value = value
      for (const listener of [...made.listeners]) listener()
    }
    if (typeof ResizeObserver !== 'undefined') {
      const resize = new ResizeObserver(measure)
      resize.observe(scroller)
      const dock = scroller.closest('[data-chat-dock-column]')?.querySelector(':scope > [data-chat-bottom-dock]')
      if (dock) resize.observe(dock)
      made.stop = () => resize.disconnect()
    }
    insets.set(scroller, inset = made)
  }
  const held = inset
  held.listeners.add(changed)
  return {
    value: () => held.value,
    stop: () => {
      held.listeners.delete(changed)
      if (held.listeners.size) return
      held.stop()
      insets.delete(scroller)
    },
  }
}

/**
 * An intersection observer over `scroller` whose view is what is on screen (@@@seen-inset): made again, its targets
 * observed again, whenever the covered bottom changes. No scroller: the window's viewport, as before.
 */
export function observeSeenArea(scroller: HTMLElement | null, callback: IntersectionObserverCallback, threshold: number[]) {
  const targets = new Set<Element>()
  let observer: IntersectionObserver
  const make = () => {
    observer = new IntersectionObserver(callback, { root: scroller, rootMargin: `0px 0px -${inset.value()}px 0px`, threshold })
    for (const target of targets) observer.observe(target)
  }
  const inset = scroller ? watchInset(scroller, () => { observer.disconnect(); make() }) : { value: () => 0, stop: () => {} }
  make()
  return {
    observe: (target: Element) => { targets.add(target); observer.observe(target) },
    unobserve: (target: Element) => { targets.delete(target); observer.unobserve(target) },
    disconnect: () => { inset.stop(); observer.disconnect() },
  }
}

/**
 * Where a message row is against its scroller: wholly above or below the view, partly on screen (`shown`), or on screen
 * enough to count as seen by the rule above.
 */
export type RowPlacement = 'above' | 'shown' | 'seen' | 'below'

/** `topCut`: the row starts above the view (wholly above, or on screen with its top cut off), so reaching it moves up. */
function placementOf(entry: SeenEntry & Pick<IntersectionObserverEntry, 'boundingClientRect'>): { where: RowPlacement; topCut: boolean } {
  const topCut = !!entry.rootBounds && entry.boundingClientRect.top < entry.rootBounds.top
  if (messageSeen(entry)) return { where: 'seen', topCut }
  if (entry.isIntersecting && entry.intersectionRect.height > 0) return { where: 'shown', topCut }
  return { where: topCut ? 'above' : 'below', topCut }
}

/**
 * @@@row-placement - follow one row's placement in its scroller, reported now and on every change. `find` gives the row
 * while it is mounted; `absent` places it from the mounted rows while it is not.
 *
 * Invariant: placement is read from the browser's intersection geometry (and the list's mounted rows), never measured in a
 * scroll handler. A row enters or leaves the view without any scroll: an opening lands on it, rows above it grow as images
 * load, the window or the composer resizes. A scroll-time reading stays stale through all of those (a pill for a mention
 * that is on screen until the reader nudges the list).
 */
export function observeRowPlacement(scroller: HTMLElement, find: () => Element | null, absent: () => RowPlacement,
  onChange: (placement: RowPlacement, topCut: boolean) => void): () => void {
  let row: Element | null = null
  // EPSILON: a row touching an edge with no area reports again once it shows a sliver.
  const intersection = observeSeenArea(scroller, (entries) => {
    const entry = entries.findLast(entry => entry.target === row)
    if (entry) { const { where, topCut } = placementOf(entry); onChange(where, topCut) }
  }, [Number.EPSILON, ...MESSAGE_SEEN_THRESHOLDS])
  // Rows mount and unmount as the list moves its window: follow the row when it appears, place it from the others meanwhile.
  const bind = () => {
    const next = find()
    if (next !== row) {
      if (row) intersection.unobserve(row)
      row = next
      if (row) intersection.observe(row)
    }
    if (!row) { const where = absent(); onChange(where, where === 'above') }
  }
  const mutations = new MutationObserver(bind)
  mutations.observe(scroller, { childList: true, subtree: true })
  bind()
  return () => { mutations.disconnect(); intersection.disconnect() }
}
