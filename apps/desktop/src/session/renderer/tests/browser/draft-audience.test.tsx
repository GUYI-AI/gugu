/**
 * A draft keeps who it is for: after another chat, a restart or a failed send, words written as a whisper are still a
 * whisper.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { act, useState } from 'react'
import { page, userEvent } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { AUTOMATION_TEST_IDS } from '@/lib/automationDom'
import { ChatStoreProvider, useDraftAttachmentsStore, useDraftMentionsStore, useDraftQuotesStore, useDraftWhispersStore, useTextDraftStore } from '@/store/chatContext'
import { chat, chatStore, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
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

const identitiesById = { peer: displayIdentity('peer', { display_name: 'Bo' }) }
const sendMessage = vi.fn(async (): Promise<string | undefined> => undefined)
const sendAttachments = vi.fn(async (): Promise<string | undefined> => undefined)
let cases = 0, open: (chatId: string) => void

/** The panel over the draft stores a signed-in account has: what they keep outlives the panel. */
function Panel({ mobile, main }: { mobile: boolean; main: string }) {
  const [chatId, setChatId] = useState(main)
  open = setChatId
  const drafts = { ...useTextDraftStore('user-1'), ...useDraftMentionsStore('user-1'), ...useDraftQuotesStore('user-1'), ...useDraftWhispersStore('user-1'), ...useDraftAttachmentsStore() }
  const messages = chatId === main ? [message({ id: `${main}-from-bo`, chat_id: main, sender_user_id: 'peer', content: 'for you only', is_whisper: true, to_user_ids: ['user-1'] })] : []
  const surface = <ChatAreaPanel mobile={mobile} />
  return <ChatStoreProvider value={{ ...chatStore(), ...drafts, identitiesById, messages, sendMessage, sendAttachments, activeChatId: chatId, activeChat: chat({ id: chatId, kind: 'group', name: chatId }) }}>
    {mobile ? <PhoneViewportShell mobile style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>{surface}</PhoneViewportShell> : surface}
  </ChatStoreProvider>
}

let harness: ReturnType<typeof createReactHarness> | undefined
const unmount = () => { harness?.cleanup(); harness = undefined }
afterEach(() => { unmount(); sendMessage.mockReset(); sendAttachments.mockReset(); document.documentElement.removeAttribute('data-phone-shell') })

async function mount(mobile: boolean, main: string) {
  await page.viewport(mobile ? 390 : 1200, mobile ? 844 : 790)
  setLocalePreference('zh-CN')
  if (mobile) document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', background: 'var(--bg)' })
  await renderWithAppProviders(harness, <LocalizationProvider><Panel mobile={mobile} main={main} /></LocalizationProvider>)
  await until('the chat is shown', () => !!editor() && document.body.textContent!.includes('for you only'))
}

const editor = () => document.querySelector<HTMLElement>('[contenteditable="true"]')
const whisperBar = () => document.querySelector('[data-testid="composer-whisper"]')?.textContent ?? ''
const quoteBar = () => document.querySelector('[data-testid="composer-quote"], [data-testid="phone-composer-quote"]')?.textContent ?? ''

async function replyToTheWhisper() {
  const bubble = document.querySelector<HTMLElement>('[data-testid="message-bubble-action-target"]')!
  bubble.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: bubble.getBoundingClientRect().top + 8 }))
  const item = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.textContent!.trim() === '回复')
  await until('the menu offers reply', () => !!item())
  await userEvent.click(item()!)
  await until('the reply is in the draft', () => !!quoteBar())
}

async function whisperFromTheMemberCard() {
  const avatar = () => document.querySelector<HTMLElement>(`[data-testid="${AUTOMATION_TEST_IDS.messageAvatarProfileButton}"]`)
  await until('the sender has a card', () => !!avatar())
  await userEvent.click(avatar()!)
  const action = () => [...document.querySelectorAll<HTMLElement>('button')].find(one => one.textContent!.trim() === '悄悄话')
  await until('the member card offers a whisper', () => !!action())
  await userEvent.click(action()!)
  await until('the draft is a whisper', () => !!whisperBar())
}

async function write(words: string) {
  await userEvent.click(editor()!)
  await userEvent.keyboard(words)
}

async function send(mobile: boolean) {
  if (mobile) await userEvent.click(page.getByRole('button', { name: '发送消息', exact: true }))
  else { await userEvent.click(editor()!); await userEvent.keyboard('{Enter}') }
}

async function leaveAndReturn(main: string) {
  await act(async () => open(`${main}-other`))
  await until('the other chat has an empty box', () => editor()?.textContent?.trim() !== '留着' && !whisperBar() && !quoteBar())
  await act(async () => open(main))
  await until('the words are back', () => editor()?.textContent?.includes('留着') === true)
}

const leave = {
  'another chat': async (_mobile: boolean, main: string) => leaveAndReturn(main),
  restart: async (mobile: boolean, main: string) => {
    await new Promise(done => setTimeout(done, 600))
    unmount()
    await mount(mobile, main)
    await until('the words are back', () => editor()?.textContent?.includes('留着') === true)
  },
}

const matrix = [false, true].flatMap(mobile => (Object.keys(leave) as (keyof typeof leave)[]).map(how => ({ mobile, how })))

it.each(matrix)('a reply to a whisper is still one after $how (phone: $mobile)', async ({ mobile, how }) => {
  const main = `quote-${++cases}`
  await mount(mobile, main)
  await replyToTheWhisper()
  await write('留着')
  await leave[how](mobile, main)
  expect(whisperBar()).toContain('悄悄话给 Bo')
  expect(quoteBar()).toContain('for you only')
  await send(mobile)
  await until('it is sent', () => sendMessage.mock.calls.length === 1)
  expect(sendMessage).toHaveBeenCalledWith('留着', expect.objectContaining({ isWhisper: true, toUserIds: ['peer'], replyToMessageId: `${main}-from-bo` }))
})

it.each(matrix)('a whisper chosen from a member card is still one after $how (phone: $mobile)', async ({ mobile, how }) => {
  const main = `card-${++cases}`
  await mount(mobile, main)
  await whisperFromTheMemberCard()
  await write('留着')
  await leave[how](mobile, main)
  expect(whisperBar()).toContain('悄悄话给 Bo')
  await send(mobile)
  await until('it is sent', () => sendMessage.mock.calls.length === 1)
  expect(sendMessage).toHaveBeenCalledWith('留着', expect.objectContaining({ isWhisper: true, toUserIds: ['peer'] }))
})

it.each([
  { mobile: false, away: false }, { mobile: true, away: false }, { mobile: false, away: true }, { mobile: true, away: true },
])('a whisper reply whose files fail to send goes back as one (phone: $mobile, away: $away)', async ({ mobile, away }) => {
  const main = `failed-${++cases}`
  let fail!: (error: Error) => void
  sendAttachments.mockImplementationOnce(() => new Promise<string | undefined>((_, reject) => { fail = reject }))
  await mount(mobile, main)
  await replyToTheWhisper()
  await userEvent.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, new File(['numbers'], 'numbers.txt', { type: 'text/plain' }))
  await write('留着')
  await send(mobile)
  await until('the files are on their way', () => sendAttachments.mock.calls.length === 1)
  if (away) await act(async () => open(`${main}-other`))
  await act(async () => fail(new Error('upload refused')))
  if (away) await act(async () => open(main))
  await until('the words are back', () => editor()?.textContent?.includes('留着') === true)
  expect(whisperBar()).toContain('悄悄话给 Bo')
  expect(quoteBar()).toContain('for you only')
  await send(mobile)
  await until('it is sent again', () => sendAttachments.mock.calls.length === 2)
  expect(sendAttachments.mock.calls[1]).toEqual([expect.anything(), expect.objectContaining({ isWhisper: true, toUserIds: ['peer'], replyToMessageId: `${main}-from-bo` })])
})

it('keeps the phone’s way out of a whisper clear of the quote’s ×', async () => {
  const main = `apart-${++cases}`
  await mount(true, main)
  await replyToTheWhisper()
  const exit = page.getByRole('button', { name: '改为公开发送' }).element().getBoundingClientRect()
  const cancel = page.getByRole('button', { name: '取消回复' }).element().getBoundingClientRect()
  expect(exit.right).toBeLessThanOrEqual(cancel.left)
  // The way out takes room from the line’s words, never from whom the whisper is for.
  const name = document.querySelector<HTMLElement>('[data-testid="composer-whisper"] .gg-one-line-quote-name')!
  await new Promise(done => setTimeout(done, 100))
  expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth)
})
