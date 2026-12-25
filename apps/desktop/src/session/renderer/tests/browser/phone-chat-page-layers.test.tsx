/**
 * What a phone chat page opens (cards, menus, sheets) belongs to the page: the page is retained (hidden) when left, not
 * unmounted, and what it opened must hide with it instead of staying over the list. It still stacks like any app
 * popup: above the notice stack (--z-notice, #3501), and it does not ride the page's back-swipe transform.
 */
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page as browserPage } from 'vitest/browser'
import { PhoneChatPage } from '@/mobile/PhoneChatPage'
import { MobileTabPager } from '@/mobile/MobileTabPager'
import { Sheet } from '@/components/ui/Sheet'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@/components/notice-host.css'

vi.mock('@capacitor/core', async (original) => {
  const actual = await original<typeof import('@capacitor/core')>()
  return { ...actual, Capacitor: { ...actual.Capacitor, getPlatform: () => 'android' } }
})
let harness: ReturnType<typeof createReactHarness>
let show: (value: boolean) => void, openSheet: (value: boolean) => void
const detail = () => document.querySelector<HTMLElement>('[data-shell-chat-detail]')!
const sheet = () => document.querySelector<HTMLElement>('[data-testid="page-sheet"]')
const seen = (element: Element) => element.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })
const native = (phase: string, progress = 0) =>
  window.dispatchEvent(new CustomEvent('gugu:native-back-progress', { detail: { phase, progress } }))

function Opener() {
  const [open, setOpen] = useState(false)
  openSheet = setOpen
  return <>
    <button>Chat</button>
    {open && <Sheet onClose={() => setOpen(false)} fullScreenMobile testId="page-sheet"><button>Inside the sheet</button></Sheet>}
  </>
}
function Shell() {
  const [shown, setShown] = useState(false)
  show = setShown
  return <div style={{ position: 'relative', display: 'flex', width: 390, height: 700 }}>
    <MobileTabPager mobile tabs={['chats', 'contacts']} activeTab="chats" covered={shown}
      swipeable={!shown} onSettle={() => {}} tabBarRef={{ current: null }}
      pages={{ chats: <div>Messages</div>, contacts: <div>Contacts</div> }} />
    <PhoneChatPage ref={{ current: null }} mobile shown={shown} enabled desktopShown={false} place="chat-1" onBack={() => setShown(false)}>
      <Opener />
    </PhoneChatPage>
  </div>
}
beforeEach(async () => {
  await browserPage.viewport(390, 844)
  harness = createReactHarness()
  await harness.render(<Shell />)
  await act(async () => show(true))
  await until('chat entry spring settled', () => detail().style.transform === '')
  await act(async () => openSheet(true))
  await until('the sheet opened from the page is on screen', () => sheet() != null && seen(sheet()!))
})
afterEach(async () => { await harness?.cleanup(); document.querySelector('.gugu-notice-deck')?.remove() })

it('hides what the page opened when the page is left, and shows it again on return', async () => {
  await act(async () => show(false))
  await until('the page is hidden', () => !seen(detail().querySelector('button')!))
  expect(sheet(), 'the sheet stays mounted with the retained page').not.toBeNull()
  expect(seen(sheet()!), 'the sheet is not left over the list').toBe(false)
  await act(async () => show(true))
  await until('the sheet is back with the page', () => seen(sheet()!))
})

it('keeps the notice stack under a sheet the page opened (#3501)', async () => {
  const deck = document.body.appendChild(document.createElement('div'))
  deck.className = 'gugu-notice-deck'
  deck.style.height = '64px'
  const box = deck.getBoundingClientRect()
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
  // Whatever of the sheet is there (its page or its input shield) is on top, never the notice card.
  expect(deck.contains(hit), 'the notice card is drawn over the sheet').toBe(false)
  expect(hit?.closest('[data-phone-chat-layers]'), `the sheet's layer is on top, got ${hit?.tagName}`).not.toBeNull()
})

it('does not carry an open sheet with the page: a back swipe does not start, and the sheet stays put', async () => {
  const before = sheet()!.getBoundingClientRect()
  native('started'); native('progressed', 0.6)
  expect(detail().style.transform, 'the page does not slide under a sheet').toBe('')
  expect(sheet()!.getBoundingClientRect().left).toBe(before.left)
  native('cancelled')
  // A page transform (the swipe, a hidden page's scale(0)) is no containing block for what it opened: it lives beside the page.
  expect(detail().contains(sheet()), 'the sheet is not drawn inside the page').toBe(false)
})
