import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { chat, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { MachinesPage } from '@/components/session-watch/MachinesPage'
import { AgentWatchScreen } from '@/components/session-watch/AgentWatchChrome'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/components/session-watch/agent-watch.css'
import '@/components/session-watch/phone-conversation.css'

vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [], phones: [], loading: false, error: null }) }))

let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  harness?.cleanup()
  document.documentElement.removeAttribute('data-phone-root')
})

async function phone(width = 390) {
  await page.viewport(width, 844)
  document.documentElement.setAttribute('data-phone-root', '')
  harness = createReactHarness()
  harness.container.setAttribute('data-phone-shell', '')
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column'
}

function expectSharedPhoneBack(screen: Element) {
  const back = screen.querySelector<HTMLElement>('[data-phone-page-back]')!
  expect(back.closest('.gg-pane-header')!.hasAttribute('data-phone-header-row')).toBe(true)
  expect([back.getBoundingClientRect().width, back.getBoundingClientRect().height]).toEqual([44, 44])
  expect(back.querySelector('svg')!.getBoundingClientRect().width).toBe(20)
  expect(getComputedStyle(back, '::before').insetBlockStart).toBe('4px')
  expect(getComputedStyle(back, '::before').boxShadow).not.toBe('none')
}

it('gives the machine picker Back the shared phone header glass', async () => {
  await phone()
  await renderWithAppProviders(harness, <MachinesPage onBack={() => {}} onOpenDevice={() => {}} />)
  const screen = page.getByTestId('agent-watch-pick-machine')
  await expect.element(screen).toBeVisible()
  expectSharedPhoneBack(screen.element())
})

// SessionTimelinePage passes phoneHeaderRow on both its screens (timeline and session App); its full render needs a
// live session, so the screen is drawn here with the same props it hands AgentWatchScreen.
it('gives the session timeline Back the shared phone header glass', async () => {
  await phone()
  await harness.render(<AgentWatchScreen title="Codex" testId="agent-watch-timeline-page" onBack={() => {}} phoneHeaderRow bodyFill>
    <div />
  </AgentWatchScreen>)
  const screen = page.getByTestId('agent-watch-timeline-page')
  await expect.element(screen).toBeVisible()
  expectSharedPhoneBack(screen.element())
})

it('holds what waits elsewhere inside the Back of an agent chat', async () => {
  await phone()
  await renderWithAppProviders(harness, <AgentWatchScreen title="Codex" testId="agent-watch-timeline-page" onBack={() => {}} phoneHeaderRow="session" backFrom={{ conversationId: 'codex' }} bodyFill>
    <div />
  </AgentWatchScreen>, { chat: { chats: [chat({ id: 'codex', kind: 'dm', calls: 4 }), chat({ id: 'other', kind: 'dm', calls: 2 })] } })
  const screen = page.getByTestId('agent-watch-timeline-page')
  await expect.element(screen).toBeVisible()
  const back = screen.element().querySelector<HTMLElement>('[data-phone-page-back]')!
  const count = back.querySelector<HTMLElement>('.gg-phone-back-count')!
  expect(count.textContent).toBe('2')
  const box = back.getBoundingClientRect()
  const mark = count.getBoundingClientRect()
  expect([box.height, box.right - mark.right, mark.width, mark.height]).toEqual([44, 10, 24, 24])
})

const long = 'Summarise yesterday’s sales for every store each morning at nine'
it.each([[320, 'Codex'], [320, long], [390, 'Codex'], [390, long]])('at %ipx keeps the agent name %s clear of a Back that shows 99+', async (width, name) => {
  await phone(width)
  await renderWithAppProviders(harness, <AgentWatchScreen title={name} testId="agent-watch-timeline-page" onBack={() => {}} phoneHeaderRow="session" centeredHeader backFrom={{ conversationId: 'codex' }} actions={<button type="button" style={{ width: 44, height: 44 }}>…</button>} bodyFill>
    <div />
  </AgentWatchScreen>, { chat: { chats: [chat({ id: 'codex', kind: 'dm', calls: 0 }), chat({ id: 'other', kind: 'dm', calls: 120 })] } })
  const screen = page.getByTestId('agent-watch-timeline-page')
  await expect.element(screen).toBeVisible()
  const back = screen.element().querySelector<HTMLElement>('[data-phone-page-back]')!
  expect(back.querySelector('.gg-phone-back-count')!.textContent).toBe('99+')
  // The words themselves, not their box: a box as wide as its column says nothing about where the name starts.
  const title = page.getByText(name).element()
  const range = document.createRange()
  range.selectNodeContents(title)
  const words = range.getBoundingClientRect()
  expect(words.left).toBeGreaterThanOrEqual(back.getBoundingClientRect().right)
  expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(screen.element().querySelector('.gg-pane-actions')!.getBoundingClientRect().left)
  if (name === 'Codex') expect(Math.abs((words.left + words.right) / 2 - width / 2)).toBeLessThan(1)
})
