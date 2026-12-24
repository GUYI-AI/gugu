// @vitest-environment jsdom
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useBackLayer } from '../../../apps/desktop/src/components/ui/sheetStack'
import { setBrowserBackPage, useBrowserBack } from '../../../apps/desktop/src/mobile/browserBack'
import { createReactHarness } from '../../support/testHarness'

// The phone web's browser back is the app's back: it closes what is open and never leaves gugu while something is.
vi.mock('../../../apps/desktop/src/platform', async (original) => {
  const actual = await original<typeof import('../../../apps/desktop/src/platform')>()
  return { ...actual, platform: { ...actual.platform, kind: 'web' } }
})
vi.mock('../../../apps/desktop/src/hooks/useMobileShell', async (original) => ({
  ...await original<typeof import('../../../apps/desktop/src/hooks/useMobileShell')>(),
  useMobileShell: () => true,
}))

let h: ReturnType<typeof createReactHarness>
let open!: (value: boolean) => void
function Root() {
  useBrowserBack()
  const [layer, setLayer] = useState(false)
  open = setLayer
  useBackLayer(() => setLayer(false), layer)
  return <p>{layer ? 'layer' : 'root'}</p>
}
// Two rounds: a back from outside React commits at the end of the first act, and the history follows in the second.
const settled = async () => {
  for (let round = 0; round < 2; round++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
}
const browserBack = async () => { await act(async () => { history.back() }); await settled() }

beforeEach(async () => {
  h = createReactHarness()
  await h.render(<Root />)
  await settled()
})
afterEach(() => { setBrowserBackPage(false); h.cleanup() })

it('takes no history entry at the root', () => {
  expect(history.state).toBeNull()
})

it('closes an open layer on browser back and stays in the app', async () => {
  await act(async () => { open(true) })
  await settled()
  expect(history.state).toEqual({ guguBack: true })
  await browserBack()
  expect(h.container.textContent).toBe('root')
  expect(history.state).toBeNull()
})

it('backs a page out through the app\'s own back, and takes the entry off when the app goes back by itself', async () => {
  const pageBack = vi.fn(() => setBrowserBackPage(false))
  window.addEventListener('gugu:native-back', pageBack)
  setBrowserBackPage(true)
  await settled()
  expect(history.state).toEqual({ guguBack: true })
  await browserBack()
  expect(pageBack).toHaveBeenCalledOnce()
  expect(history.state).toBeNull()

  setBrowserBackPage(true)
  await settled()
  const depth = history.length
  setBrowserBackPage(false) // the page's own back button
  await settled()
  expect(history.state).toBeNull()
  expect(pageBack).toHaveBeenCalledOnce()
  expect(history.length).toBe(depth)
  window.removeEventListener('gugu:native-back', pageBack)
})
