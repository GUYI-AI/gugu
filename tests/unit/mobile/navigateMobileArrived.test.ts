// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { navigateMobile } from '../../../apps/desktop/src/mobile/navigateMobile'

vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
afterEach(() => {
  document.body.innerHTML = ''
  Reflect.deleteProperty(document, 'startViewTransition')
})

// The phone tab bar's capsules are named only under data-mobile-arrived (tokens.css). Named in the old capture too, their
// groups outlived the bar for the whole transition when it left: an empty glass pill over the new page (owner 12-07).
it('marks only the destination capture as arrived, and clears the mark when the transition ends', async () => {
  document.body.innerHTML = '<div data-mobile-tab-pager></div>'
  const root = document.documentElement
  let finish = () => {}
  const seen: Record<string, string | undefined> = {}
  Object.assign(document, {
    // As in the browser, the old state is captured first and the update runs later, after startViewTransition returned.
    startViewTransition: (update: () => void) => {
      seen.oldCapture = root.dataset.mobileArrived
      queueMicrotask(() => { update(); seen.newCapture = root.dataset.mobileArrived })
      return { finished: new Promise<void>((resolve) => { finish = resolve }), skipTransition: () => {} }
    },
  })
  navigateMobile(() => { seen.duringUpdate = root.dataset.mobileArrived }, 'push')
  await Promise.resolve()
  expect(seen).toEqual({ oldCapture: undefined, duringUpdate: undefined, newCapture: '' })
  finish()
  await Promise.resolve(); await Promise.resolve()
  expect(root.dataset.mobileArrived).toBeUndefined()
  expect(root.dataset.mobileDirection).toBeUndefined()
})
