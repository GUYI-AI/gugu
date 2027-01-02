import { injectingInput } from '../../../../foundation/person-input'
import type { LeasablePage } from './page-protocol'

// A projection and its host share this object for exactly one physical page. No title or tab lookup.
const hands = new WeakMap<object, AbortController | null>()
// No trusted resume event exists. Neither a new lease nor inspection is the person's consent.
const taken = new WeakSet<object>()
const paused = () => new Error('The person took over this page. It remains read-only. Do not submit, close or retry. Leave the next action to the person.')

export function personTakesPage(page: object) {
  taken.add(page)
  hands.get(page)?.abort(paused())
}

// A person can edit between two leases. Null means a page we still observe, with no current borrower.
function observe(page: LeasablePage) {
  const press = (_event: unknown, input: { type: string }) => {
    if (!injectingInput() && (input.type === 'keyDown' || input.type === 'mouseDown' || input.type === 'mouseWheel')) personTakesPage(page)
  }
  page.on('before-input-event', press)
  page.on('before-mouse-event', press)
  page.once('destroyed', () => {
    page.removeListener('before-input-event', press)
    page.removeListener('before-mouse-event', press)
    hands.get(page)?.abort(new Error('The page was closed'))
    hands.delete(page)
  })
}

export function watchPageHandover(page: LeasablePage) {
  if (!hands.has(page)) observe(page)
  const hand = new AbortController()
  hands.set(page, hand)
  return {
    signal: hand.signal,
    assertControl() {
      if (taken.has(page)) throw paused()
    },
    dispose() {
      if (hands.get(page) === hand) hands.set(page, null)
    },
  }
}
