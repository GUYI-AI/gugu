import { injectingInput } from '../../../../foundation/person-input'
import type { LeasablePage } from './page-protocol'

// A projection and its host share this object for exactly one physical page. No title or tab lookup.
const hands = new WeakMap<object, AbortController>()
const needsRead = new WeakSet<object>()

export function personTakesPage(page: object) {
  const hand = hands.get(page)
  if (!hand || hand.signal.aborted) return
  needsRead.add(page)
  hand.abort(new Error('The person took over this page. Stop and leave their edits alone. Ask before resuming, then release the tab, get it again and inspect it.'))
}

/** Unlike recent user activation, a handover is permanent for this lease, even after blur or undo. */
export function watchPageHandover(page: LeasablePage) {
  const hand = new AbortController()
  hands.set(page, hand)
  const press = (_event: unknown, input: { type: string }) => {
    if (!injectingInput() && (input.type === 'keyDown' || input.type === 'mouseDown' || input.type === 'mouseWheel')) personTakesPage(page)
  }
  page.on('before-input-event', press)
  page.on('before-mouse-event', press)
  return {
    signal: hand.signal,
    inspected() {
      hand.signal.throwIfAborted()
      if (hands.get(page) === hand) needsRead.delete(page)
    },
    assertControl() {
      hand.signal.throwIfAborted()
      if (needsRead.has(page)) throw new Error('The person used this page. Inspect it again before acting and do not submit their edits.')
    },
    dispose() {
      if (hands.get(page) === hand) hands.delete(page)
      page.removeListener('before-input-event', press)
      page.removeListener('before-mouse-event', press)
    },
  }
}
