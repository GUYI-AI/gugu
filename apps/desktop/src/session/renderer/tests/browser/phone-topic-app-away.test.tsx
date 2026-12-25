import { createRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ActiveChatArea } from '@/components/ActiveChatArea'
import { link } from '@/lib/connection/link'
import { askReveal } from '@/hooks/useSourceMessageReveal'
import { UI_EVENTS } from '@/lib/uiEvents'
import '@/i18n/registerMainCatalog'
import { LocalizationProvider } from '@/i18n'
import { PhoneChatPage, type PhoneChatPageHandle } from '@/mobile/PhoneChatPage'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { ThemeProvider } from '@/store/theme'
import type { ConversationSnapshot } from '@/store/chatWindowCache'
import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { chatWindowStub } from '../../../../../../../tests/support/chatWindowStub'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'

// A15: a reader of a short phone topic who sends the app to the background comes back where they were. The app being
// away stops presence (reads), never layout: the topic's source card and the composer stay, so nothing reshapes the list
// and nothing pins the reader to the newest message.

const front = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  return { active: true, listeners, set(active: boolean) { this.active = active; for (const listener of listeners) listener() } }
})
vi.mock('@/lib/onScreenChat', async original => {
  const { useSyncExternalStore } = await import('react')
  return { ...await original<object>(), useAppActive: () => useSyncExternalStore(
    (listener: () => void) => { front.listeners.add(listener); return () => { front.listeners.delete(listener) } }, () => front.active) }
})
vi.mock('@/lib/messageIngest', async original => {
  const existing = await original<typeof import('@/lib/messageIngest')>()
  return { ...existing, visibleMessageRows: (viewer: string, rows: Parameters<typeof existing.visibleMessageRows>[1]) =>
    rows.every(row => row.id === 'topic-source') ? Promise.resolve(rows) : existing.visibleMessageRows(viewer, rows) }
})
vi.mock('@/lib/identityReadAdapter', async original => {
  const existing = await original<typeof import('@/lib/identityReadAdapter')>()
  return { ...existing, readDisplayIdentities: (ids: readonly string[], signal?: AbortSignal) => ids.length === 1 && ids[0] === 'source-author'
    ? Promise.resolve([displayIdentity('source-author', { display_name: 'Rowan' })]) : existing.readDisplayIdentities(ids, signal) }
})
vi.mock('@/lib/chat', async original => ({
  ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble'),
  readAuthorizedMessageById: async (id: string) => id === 'topic-source'
    ? message({ id, chat_id: 'group', sender_user_id: 'source-author', content: 'Route is set:\n1. Meet at 8\n2. Up the north slope\n3. Bring lunch\n4. Down by the lake\n5. Back by 4' }) : null,
}))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => {
  harness?.cleanup(); harness = undefined
  front.set(true)
  link.os(true)
  document.documentElement.removeAttribute('data-phone-root')
})

const REPLIES = 19
const frames = (n: number) => new Promise<void>((resolve) => { const step = (k: number) => k <= 0 ? setTimeout(resolve) : requestAnimationFrame(() => step(k - 1)); step(n) })

async function mountShortTopic() {
  await page.viewport(402, 874)
  document.documentElement.setAttribute('data-phone-root', '')
  harness = createReactHarness()
  const group = chat({ id: 'group', kind: 'group', name: 'Hiking' })
  const topic = chat({ ...group, id: 'topic', kind: 'topic', avatar: null, name: 'Route', source_chat_id: 'group', source_message_id: 'topic-source' })
  const state = chatWindowStub()
  // Short enough that the list scrolls only a little more than the source card's height (the reported topic: 276px).
  state.write('topic', () => Array.from({ length: REPLIES }, (_, i) => message({ id: `reply-${i + 1}`, chat_id: 'topic', seq: i + 1,
    sender_user_id: i % 2 ? 'user-1' : 'reader', is_mine: i % 2 === 1, created_at: new Date(Date.UTC(2026, 11, 18, 8, i)).toISOString(), content: `Reply ${i + 1}` })))
  const settled: ConversationSnapshot = { ...state.conversations.read('topic'), loading: false, openSettled: true }
  const markMessageVisible = vi.fn()
  const actions = state.conversations.actions
  const host = harness.container
  host.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--bg);color:var(--fg)'
  await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider>
    <PhoneViewportShell mobile data-phone-shell="" data-ta-scope="" data-gugu-shell-phase="active"
      style={{ display: 'flex', width: '100vw', flexDirection: 'column', position: 'fixed', left: 0, overflow: 'hidden', background: 'var(--bg)' }}>
      <PhoneChatPage ref={createRef<PhoneChatPageHandle>()} mobile shown enabled desktopShown={false} place="topic" onBack={() => {}}>
        <div className="flex min-h-0 min-w-0 flex-[1_1_auto]"><ActiveChatArea mobile imPage chatId="topic" navigationTarget onBack={() => {}} /></div>
      </PhoneChatPage>
    </PhoneViewportShell>
  </LocalizationProvider></ThemeProvider>, {
    auth: { id: 'user-1', avatarUrl: '' },
    chat: { conversations: { ...state.conversations, read: () => settled, actions: (...args: Parameters<typeof actions>) => ({ ...actions(...args), markMessageVisible }) },
      markMessageVisible, activeChat: topic, activeChatId: 'topic', chats: [topic, group],
      identitiesById: { 'user-1': displayIdentity('user-1', { display_name: 'Kai' }), reader: displayIdentity('reader', { display_name: 'Alex' }) } },
  })
  await until('the replies laid out', () => !!host.querySelector(`[data-msg-id="reply-${REPLIES}"][data-laid-out]`))
  const origin = () => host.querySelector<HTMLElement>('[data-testid="phone-topic-origin"]')
  const scroller = () => [...host.querySelectorAll<HTMLElement>('[data-message-list-flow]')].find(flow => flow.checkVisibility())!.parentElement!
  const composer = () => host.querySelector<HTMLElement>('[data-chat-composer-host]')
  return { host, origin, scroller, composer, markMessageVisible }
}

async function atTop(scroller: HTMLElement, top: number) {
  scroller.scrollTop = top
  await frames(4)
  expect(scroller.scrollTop).toBe(top)
}

it.each([0, 120])('A15: a short topic read from %ipx keeps its source card, composer and place while the app is away', async (top) => {
  const view = await mountShortTopic()
  await until('the source card shown', () => !!view.origin())
  const scroller = view.scroller()
  // The case only means something while the source card and the composer outweigh the distance left to the bottom.
  const range = scroller.scrollHeight - scroller.clientHeight
  expect(range).toBeGreaterThan(200)
  expect(range).toBeLessThan(320)
  await atTop(scroller, top)

  front.set(false)
  await frames(6)
  expect(view.origin()).not.toBeNull()
  expect(view.composer()?.checkVisibility()).toBe(true)
  expect(scroller.scrollTop).toBe(top)

  front.set(true)
  await frames(6)
  expect(view.origin()).not.toBeNull()
  expect(scroller.scrollTop).toBe(top)
})

it('A15: the source card read once stays through a dropped link, and the reader stays put', async () => {
  const view = await mountShortTopic()
  await until('the source card shown', () => !!view.origin())
  const scroller = view.scroller()
  await atTop(scroller, 0)

  link.os(false)
  await frames(6)
  expect(view.origin()).not.toBeNull()
  link.os(true)
  await frames(6)
  expect(view.origin()).not.toBeNull()
  expect(scroller.scrollTop).toBe(0)
})

it('A15: nothing is marked read while the app is away; the same rows are once it is back', async () => {
  front.set(false)
  const view = await mountShortTopic()
  await frames(10)
  expect(view.markMessageVisible).not.toHaveBeenCalled()

  front.set(true)
  await until('a laid-out reply marked read', () => view.markMessageVisible.mock.calls.length > 0)
})

it('A15: a reveal asked while the app is away runs once when it is back, neither lost nor repeated', async () => {
  const view = await mountShortTopic()
  await until('the source card shown', () => !!view.origin())
  const flashes: string[] = []
  const observer = new MutationObserver(records => {
    for (const record of records) {
      const row = record.target as HTMLElement
      if (row.classList.contains('msg-src-flash') && !(record.oldValue ?? '').includes('msg-src-flash')) flashes.push(row.dataset.msgId ?? '')
    }
  })
  observer.observe(view.host, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true })
  const ask = () => window.dispatchEvent(new CustomEvent(UI_EVENTS.chatAsked, { detail: { chatId: 'topic' } }))

  front.set(false)
  await frames(4)
  askReveal('topic', 'reply-3')
  ask()
  await frames(10)
  expect(flashes).toEqual([])

  front.set(true)
  await until('the asked reply flashed', () => flashes.length > 0)
  ask()
  await frames(10)
  observer.disconnect()
  expect(flashes).toEqual(['reply-3'])
})

it('A15: an unread jump asked while the app is away reads nothing until it is back, then lands once', async () => {
  const view = await mountShortTopic()
  await until('the source card shown', () => !!view.origin())
  const scroller = view.scroller()
  await atTop(scroller, 120)
  // The store's markRead runs deps.saw once the reveal confirms (chatUnreadStreamNavigation): confirm stands for it.
  const saw = vi.fn(), rejected = vi.fn()
  front.set(false)
  await frames(4)
  window.dispatchEvent(new CustomEvent(UI_EVENTS.openUnreadMessage, { detail: { token: 'away-jump', chatId: 'topic', viewport: 'primary',
    messageId: 'reply-2', messageSeq: 2, isCurrent: () => true, confirm: (id: string) => saw('topic', id), reject: rejected } }))
  await frames(10)
  expect(saw).not.toHaveBeenCalled()
  expect(scroller.scrollTop).toBe(120)

  front.set(true)
  await until('the jump confirmed or failed', () => saw.mock.calls.length > 0 || rejected.mock.calls.length > 0)
  await frames(10)
  expect(rejected).not.toHaveBeenCalled()
  expect(saw.mock.calls).toEqual([['topic', 'reply-2']])
  // Landed on the asked reply, not pinned to the newest one.
  expect(scroller.scrollTop).toBeLessThan(scroller.scrollHeight - scroller.clientHeight - 80)
})
