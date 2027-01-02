import { injectingInput } from '../../../../foundation/person-input'
import type { LeasablePage } from './page-protocol'

// A projection and its host share this object for exactly one physical page. No title or tab lookup.
const hands = new WeakMap<object, AbortController>()
// No trusted resume event exists. Neither a new lease nor inspection is the person's consent.
const taken = new WeakSet<object>()
const paused = () => new Error('The person took over this page. It remains read-only. Do not submit, close or retry. Leave the next action to the person.')

export function personTakesPage(page: object) {
  taken.add(page)
  hands.get(page)?.abort(paused())
}

/** Unlike recent user activation, a handover is permanent for this page, even after blur or undo. */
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
    assertControl() {
      if (taken.has(page)) throw paused()
    },
    dispose() {
      if (hands.get(page) === hand) hands.delete(page)
      page.removeListener('before-input-event', press)
      page.removeListener('before-mouse-event', press)
    },
  }
}
