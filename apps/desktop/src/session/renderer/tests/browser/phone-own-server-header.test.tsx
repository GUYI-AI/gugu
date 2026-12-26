import { afterEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { chat, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { ChatPageHeader } from '@/components/chat/ChatPageHeader'
import { AgentWatchScreen } from '@/components/session-watch/AgentWatchChrome'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/mobile/phone-header-chrome.css'
import '@/mobile/chat/phone-conversation.css'
import '@/components/session-watch/agent-watch.css'
import '@/components/session-watch/phone-conversation.css'

const host = globalThis as { guguOwnServer?: unknown }
let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  harness?.cleanup()
  delete host.guguOwnServer
  document.documentElement.removeAttribute('data-phone-root')
})

const long = 'Summarise yesterday’s sales for every store each morning at nine'
const chats = [chat({ id: 'codex', kind: 'dm', calls: 0 }), chat({ id: 'other', kind: 'dm', calls: 120 })]
const heads = {
  'an agent': (name: string) => <AgentWatchScreen title={name} testId="head" onBack={() => {}} phoneHeaderRow="session" centeredHeader backFrom={{ conversationId: 'codex' }} actions={<button type="button" style={{ width: 44, height: 44 }}>…</button>} bodyFill>
    <div />
  </AgentWatchScreen>,
  'a group': (name: string) => <div data-testid="head" data-phone-chat-surface="">
    <ChatPageHeader chat={chats[0]!} name={name} avatar={null} isAgent={false} source={undefined} sourceName={null} mobile onBack={() => {}} onOpenInfo={() => {}} actions={<button type="button" style={{ width: 44, height: 44 }}>…</button>} />
  </div>,
}

it.each((['an agent', 'a group'] as const).flatMap(kind => [320, 390].flatMap(width => [[kind, width, 'Codex'], [kind, width, long]] as const)))('in %s chat at %ipx on an own server, lines the mark up after a Back that shows 99+ (%s)', async (kind, width, name) => {
  host.guguOwnServer = { url: 'https://gugu.example.test', anonKey: 'anon' }
  await page.viewport(width, 844)
  document.documentElement.setAttribute('data-phone-root', '')
  harness = createReactHarness()
  harness.container.setAttribute('data-phone-shell', '')
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column'
  await renderWithAppProviders(harness, heads[kind](name), { chat: { chats } })
  const head = page.getByTestId('head').element()
  await expect.element(page.getByTestId('own-server-mark')).toBeVisible()
  const count = head.querySelector<HTMLElement>('.gg-phone-back-count')!
  expect(count.textContent).toBe('99+')
  const back = count.closest('button')!
  const mark = page.getByTestId('own-server-mark').element().getBoundingClientRect()
  expect(mark.left).toBeGreaterThanOrEqual(back.getBoundingClientRect().right - .5)
  // Still the header's glass button, wide enough to hold its count.
  expect(getComputedStyle(back, '::before').boxShadow).not.toBe('none')
  expect(back.getBoundingClientRect().right).toBeGreaterThanOrEqual(count.getBoundingClientRect().right)
  const title = page.getByText(name).element()
  const range = document.createRange()
  range.selectNodeContents(title)
  expect(range.getBoundingClientRect().left).toBeGreaterThanOrEqual(mark.right - .5)
})
