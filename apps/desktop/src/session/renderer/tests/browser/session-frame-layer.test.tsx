/**
 * The session page draws its popups inside the shell's session frame, which is a stacking context of its own. A modal
 * one still has to cover the notice stack, which sits under every dialog, so the frame rises while it is open.
 */
import { act, useEffect, useState } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import { Sheet } from '@/components/ui/Sheet'
import { markModalFrame } from '@/components/sessionpage/markModalFrame'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@/components/notice-host.css'
import '@/components/sessionpage/EmdashSessionFrame.css'

let harness: ReturnType<typeof createReactHarness>
let openSheet: (value: boolean) => void

function Frame() {
  const [mount, setMount] = useState<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  openSheet = setOpen
  useEffect(() => mount ? markModalFrame(mount) : undefined, [mount])
  return <div data-emdash-slot="task" style={{ position: 'fixed', inset: 0 }}>
    <div className="gg-session-frame" style={{ height: '100%' }}>
      <div className="gg-session-frame-host">
        <div ref={setMount} className="gugu-skin">
          <UiPortalContainerProvider value={mount}>
            {open && mount && <Sheet onClose={() => setOpen(false)} testId="session-sheet"><button>Inside the sheet</button></Sheet>}
          </UiPortalContainerProvider>
        </div>
      </div>
    </div>
  </div>
}

beforeEach(async () => {
  await browserPage.viewport(1000, 700)
  harness = createReactHarness()
  await harness.render(<Frame />)
  const deck = document.body.appendChild(document.createElement('div'))
  deck.className = 'gugu-notice-deck'
  deck.style.height = '64px'
})
afterEach(async () => { await harness?.cleanup(); document.querySelector('.gugu-notice-deck')?.remove() })

const underDeck = () => {
  const deck = document.querySelector('.gugu-notice-deck')!
  const box = deck.getBoundingClientRect()
  return { deck, hit: document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)! }
}

it('leaves the notice stack above the session page, and covers it while a sheet is open there', async () => {
  expect(underDeck().deck.contains(underDeck().hit), 'the notice card is on top of the page').toBe(true)
  await act(async () => openSheet(true))
  await until('the sheet is on screen', () => document.querySelector('[data-testid="session-sheet"]') != null)
  await until('the sheet is over the notice card', () => !underDeck().deck.contains(underDeck().hit))
  await act(async () => openSheet(false))
  await until('the notice card is back on top', () => underDeck().deck.contains(underDeck().hit))
})
