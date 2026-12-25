/**
 * The owner of an Agent reads its whispers without being either end. Replying to one is offered, and the reply goes to
 * that Agent alone.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { page, userEvent } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { UI_EVENTS } from '@/lib/uiEvents'
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'
import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/i18n/registerContactsCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

vi.mock('@/platform', async () => ({ ...(await import('../../../../../../../tests/support/capacitorPlatformTestDouble')), platform: { ...(await import('../../../../../../../tests/support/capacitorPlatformTestDouble')).platform, kind: 'web' } }))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
vi.mock('@/hooks/useRoomCollab', async original => ({ ...await original<object>(), useRoomCollab: () => ({ snapshot: null, error: null, reload: vi.fn(), authorityRevision: 0 }) }))

const room = chat({ id: 'room', kind: 'group', name: 'Design studio' })
const agent = (id: string, name: string, owner: string) => displayIdentity(id, { type: 'agent', display_name: name, owner_user_id: owner })
const identitiesById = {
  swift: agent('swift', 'Swift', 'user-1'), wren: agent('wren', 'Wren', 'user-1'),
  tern: agent('tern', 'Tern', 'another-owner'), lark: agent('lark', 'Lark', 'another-owner'),
}
const whisper = (id: string, seq: number, from: string, to: string) => message({
  id, seq, chat_id: room.id, sender_user_id: from, content: `${from} to ${to}`, is_whisper: true, to_user_ids: [to],
})
const messages = [whisper('asked', 1, 'swift', 'tern'), whisper('answered', 2, 'tern', 'swift'), whisper('mine', 3, 'wren', 'swift'), whisper('theirs', 4, 'tern', 'lark')]

let harness: ReturnType<typeof createReactHarness> | undefined
const sendMessage = vi.fn(async (): Promise<string | undefined> => undefined)
afterEach(() => {
  sessionAnnotations.forConversation({ kind: 'chat', chatId: room.id }).clear()
  harness?.cleanup(); harness = undefined; sendMessage.mockClear(); document.documentElement.removeAttribute('data-phone-shell')
})

async function mount(mobile: boolean, shown = messages) {
  await page.viewport(mobile ? 390 : 1200, mobile ? 844 : 790)
  setLocalePreference('zh-CN')
  if (mobile) document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', background: 'var(--bg)' })
  const surface = <ChatAreaPanel mobile={mobile} />
  await renderWithAppProviders(harness, <LocalizationProvider>{mobile ? <PhoneViewportShell mobile style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>{surface}</PhoneViewportShell> : surface}</LocalizationProvider>, {
    chat: { activeChat: room, activeChatId: room.id, identitiesById, messages: shown, sendMessage },
  })
  await until('the messages are shown', () => document.body.textContent!.includes('tern to lark'))
}

const bubble = (text: string) => [...document.querySelectorAll<HTMLElement>('[data-testid="message-bubble-action-target"]')].find(one => one.textContent!.includes(text))!

async function replyFromMenu(text: string) {
  bubble(text).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: bubble(text).getBoundingClientRect().top + 8 }))
  const item = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.textContent!.trim() === '回复')
  await until('the menu offers reply', () => !!item())
  await userEvent.click(item()!)
}

it.each([
  [false, 'swift to tern', 'asked', 'swift', 'Swift'],
  [true, 'swift to tern', 'asked', 'swift', 'Swift'],
  [false, 'tern to swift', 'answered', 'swift', 'Swift'],
  // Both ends are this person's: the reply goes to the author.
  [false, 'wren to swift', 'mine', 'wren', 'Wren'],
])('answers the owned Agent privately (phone: %s, %s)', async (mobile, text, id, peer, name) => {
  await mount(mobile)
  await replyFromMenu(text)
  await until('the composer names who gets it', () => !!document.querySelector('[data-testid="composer-whisper"]')?.textContent?.includes(`悄悄话给 ${name}`))
  await userEvent.click(document.querySelector<HTMLElement>('[contenteditable="true"]')!)
  await userEvent.keyboard('收到')
  if (mobile) await userEvent.click(page.getByRole('button', { name: '发送消息', exact: true }))
  else await userEvent.keyboard('{Enter}')
  await until('the reply is sent', () => sendMessage.mock.calls.length > 0)
  expect(sendMessage).toHaveBeenCalledWith(expect.stringContaining('收到'), expect.objectContaining({ isWhisper: true, toUserIds: [peer], replyToMessageId: id }))
})

it('sends a comment on the whisper to the owned Agent with the words it is about', async () => {
  await mount(false)
  await replyFromMenu('swift to tern')
  act(() => { sessionAnnotations.forConversation({ kind: 'chat', chatId: room.id }).add({
    kind: 'message', messageId: 'asked', authorId: 'swift', authorName: 'Swift', text: 'swift to tern', annotation: 'check this',
    source: { kind: 'chat', chatId: room.id, messageId: 'asked' }, audience: { is_whisper: true, sender_user_id: 'swift', to_user_ids: ['tern'] },
  }) })
  await userEvent.click(document.querySelector<HTMLElement>('[contenteditable="true"]')!)
  await userEvent.keyboard('收到{Enter}')
  await until('the reply is sent', () => sendMessage.mock.calls.length > 0)
  expect(sendMessage).toHaveBeenCalledWith(expect.stringContaining('收到'), expect.objectContaining({
    isWhisper: true, toUserIds: ['swift'],
    annotations: [expect.objectContaining({ source: expect.objectContaining({ excerpt: 'swift to tern' }) })],
  }))
})

it('quotes a loaded whisper with its author and words although the server preview carries none', async () => {
  const reply = message({
    id: 'near', seq: 5, chat_id: room.id, sender_user_id: 'user-1', is_mine: true, content: 'reply near', is_whisper: true, to_user_ids: ['swift'], reply_to_message_id: 'asked',
  })
  await mount(false, [...messages, reply])
  const quote = () => document.querySelector('[data-testid="message-reply-quote"]')?.textContent ?? ''
  await until('the reply shows its quote', () => quote().includes('swift to tern'))
  expect(quote()).toContain('Swift')
})

it('sends nothing for a quoted whisper with nobody to answer', async () => {
  await mount(false)
  const source = messages[3]!
  await act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.quoteMessage, { detail: { messageId: source.id, source, senderName: 'Tern', content: source.content } })) })
  await until('the composer says so', () => document.body.innerHTML.includes('原消息不可用'))
  await userEvent.click(document.querySelector<HTMLElement>('[contenteditable="true"]')!)
  await userEvent.keyboard('收到{Enter}')
  await new Promise(resolve => setTimeout(resolve, 300))
  expect(sendMessage).not.toHaveBeenCalled()
})
