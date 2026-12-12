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
 * Where a message row is against its scroller: wholly above or below the view, partly on screen (`shown`), or on screen
 * enough to count as seen by the rule above.
 */
export type RowPlacement = 'above' | 'shown' | 'seen' | 'below'

function placementOf(entry: SeenEntry & Pick<IntersectionObserverEntry, 'boundingClientRect'>): RowPlacement {
  if (messageSeen(entry)) return 'seen'
  if (entry.isIntersecting && entry.intersectionRect.height > 0) return 'shown'
  return entry.rootBounds && entry.boundingClientRect.top < entry.rootBounds.top ? 'above' : 'below'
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
  onChange: (placement: RowPlacement) => void): () => void {
  let row: Element | null = null
  // EPSILON: a row touching an edge with no area reports again once it shows a sliver.
  const intersection = new IntersectionObserver((entries) => {
    const entry = entries.findLast(entry => entry.target === row)
    if (entry) onChange(placementOf(entry))
  }, { root: scroller, threshold: [Number.EPSILON, ...MESSAGE_SEEN_THRESHOLDS] })
  // Rows mount and unmount as the list moves its window: follow the row when it appears, place it from the others meanwhile.
  const bind = () => {
    const next = find()
    if (next !== row) {
      if (row) intersection.unobserve(row)
      row = next
      if (row) intersection.observe(row)
    }
    if (!row) onChange(absent())
  }
  const mutations = new MutationObserver(bind)
  mutations.observe(scroller, { childList: true, subtree: true })
  bind()
  return () => { mutations.disconnect(); intersection.disconnect() }
}
