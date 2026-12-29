import { act, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { RightPanel } from '@/components/chat/RightPanel'
import { MobileTabPager } from '@/mobile/MobileTabPager'
import { PhoneChatPage } from '@/mobile/PhoneChatPage'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { Dialog, DialogContent, DialogTitle } from '@renderer/lib/ui/dialog'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'

// The app: the native shell reports the keyboard and never resizes the WebView (@@@keyboard-told-to-page).
vi.mock('@capacitor/core', async (original) => {
  const actual = await original<typeof import('@capacitor/core')>()
  return { ...actual, Capacitor: { ...actual.Capacitor, isNativePlatform: () => true, getPlatform: () => 'android' } }
})

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(async () => { await harness?.cleanup(); harness = undefined })

const INSET = 312
function keyboard(phase: string) {
  window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: true, inset: INSET, duration: 285, easing: 'linear', phase }))
}
const bottom = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().bottom
const inset = (selector: string) => getComputedStyle(document.querySelector(selector)!).getPropertyValue('--phone-keyboard-inset')

// @@@phone-keyboard-inset - The product's shell mounts under the first-run page while the keyboard is already up, with no
// new report: it ends at the keyboard from its first frame, and so does a body-level dialog. The variable is on the boxes
// that read it and nowhere else: inherited from the root, each keyboard move restyled the whole page.
it('a shell mounted between the keyboard\'s target and its rest ends at the keyboard; only the boxes that read the inset carry it', async () => {
  await page.viewport(375, 720)
  let mountProduct!: () => void
  // Both fill the screen from its top, one over the other, as the first-run page and the product do.
  const over = { position: 'absolute', top: 0, left: 0, right: 0 } as const
  function Gate() {
    const [product, setProduct] = useState(false)
    mountProduct = () => setProduct(true)
    return <>
      <PhoneViewportShell mobile data-first-run="" style={over} />
      {product && <PhoneViewportShell mobile data-product="" style={over}>
        <p data-bystander="">chat</p>
        <Dialog open><DialogContent data-testid="dialog"><DialogTitle>Webhook</DialogTitle></DialogContent></Dialog>
      </PhoneViewportShell>}
    </>
  }
  harness = createReactHarness()
  await harness.render(<Gate />)
  await act(async () => { keyboard('target') })
  await act(async () => { mountProduct() })
  await until('the dialog is open', () => document.querySelector('[data-testid="dialog"]') !== null)
  expect(inset('[data-testid="dialog"]')).toBe(`${INSET}px`)
  expect(inset(':root')).toBe('')
  expect(inset('[data-bystander]')).toBe('')
  expect(bottom('[data-product]')).toBe(720 - INSET)
  expect(bottom('[data-testid="dialog"]')).toBeLessThanOrEqual(720 - INSET)
  // Focus moving does not take it back to no keyboard either.
  await act(async () => { document.dispatchEvent(new FocusEvent('focusin')) })
  expect(inset('[data-testid="dialog"]')).toBe(`${INSET}px`)
  expect(bottom('[data-product]')).toBe(720 - INSET)
})

// A page from the chat's right slot ends at the keyboard once, whether the chat page under it is at rest or sliding: a
// transform makes that page, already ending at the keyboard and starting below the shell's top padding (the safe area in
// the app), the fixed panel's containing block.
for (const top of [0, 44]) it(`a right-slot page ends at the keyboard while the chat page under it slides back (shell top ${top})`, async () => {
  await page.viewport(375, 720)
  function Chat() {
    return <PhoneViewportShell mobile style={{ position: 'fixed', left: 0, right: 0, paddingTop: top, boxSizing: 'border-box' }}>
      <div style={{ position: 'relative', display: 'flex', width: '100%', height: '100%' }}>
        <MobileTabPager mobile tabs={['chats', 'contacts']} activeTab="chats" covered swipeable={false} onSettle={() => {}}
          tabBarRef={{ current: null }} pages={{ chats: <div>Messages</div>, contacts: <div>Contacts</div> }} />
        <PhoneChatPage mobile shown enabled desktopShown={false} place="chat-1" onBack={() => {}} ref={null}>
          <RightPanel testId="members"><div style={{ flex: 1 }}>Members</div></RightPanel>
        </PhoneChatPage>
      </div>
    </PhoneViewportShell>
  }
  harness = createReactHarness()
  await harness.render(<Chat />)
  await act(async () => { keyboard('target') })
  const detail = () => document.querySelector<HTMLElement>('[data-shell-chat-detail]')!
  await until('the chat page is at rest', () => detail().style.transform === '')
  expect(bottom('[data-shell-chat-detail]')).toBe(720 - INSET)
  expect(bottom('[data-testid="members"]')).toBe(720 - INSET)
  const back = (phase: string, progress = 0) =>
    window.dispatchEvent(new CustomEvent('gugu:native-back-progress', { detail: { phase, progress } }))
  await act(async () => { back('started'); back('progressed', 0.4) })
  await until('the chat page slides', () => detail().style.transform.startsWith('translateX('))
  expect(bottom('[data-shell-chat-detail]')).toBe(720 - INSET)
  expect(bottom('[data-testid="members"]')).toBe(720 - INSET)
  const top0 = document.querySelector('[data-testid="members"]')!.getBoundingClientRect().top
  await act(async () => { back('cancelled') })
  await until('the chat page is back at rest', () => detail().style.transform === '')
  expect(bottom('[data-testid="members"]')).toBe(720 - INSET)
  expect(document.querySelector('[data-testid="members"]')!.getBoundingClientRect().top).toBe(top0)
})
