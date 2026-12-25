/**
 * A draft keeps who it is for: after another chat, a restart or a failed send, words written as a whisper are still a
 * whisper. A picture annotated from a whisper is only for that whisper's other side.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { act, useState } from 'react'
import { page, userEvent } from 'vitest/browser'
import { toast } from 'sonner'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { NoticeHost } from '@/components/NoticeHost'
import { ImagePreviewProvider } from '@/components/ImagePreviewProvider'
import { chatService } from '@/lib/chat'
import { openImageViewer } from '@/lib/imageViewer'
import { APP_COMPOSE_EVENT } from '@/session/shared/extensions/app-runtime-protocol'
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'
import { publishRendererSession } from '@/lib/sessionPublication'
import { useUnsentNotices } from '@/lib/unsentNotices'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { AUTOMATION_TEST_IDS } from '@/lib/automationDom'
import { writeChatDraft } from '@/store/chatDraftStorage'
import { ChatStoreProvider, useDraftAttachmentsStore, useDraftStore } from '@/store/chatContext'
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
// Members to @, only for the case that names one.
const roster = vi.hoisted(() => ({ snapshot: null as null | { humans: object[]; agents: object[] } }))
vi.mock('@/hooks/useRoomCollab', async original => ({ ...await original<object>(), useRoomCollab: () => ({ snapshot: roster.snapshot, error: null, reload: vi.fn(), authorityRevision: 0 }) }))

// “Done” asks the server only whether the chat can be read.
vi.mock('@/session/shared/extensions/app-send-core', async original => ({ ...await original<object>(),
  composeInChat: async (_platform: unknown, { chat: chatId, text, images }: { chat: string; text: string; images: unknown[] }) => ({ chatId, text, images }) }))

const identitiesById = { peer: displayIdentity('peer', { display_name: 'Bo' }), cy: displayIdentity('cy', { display_name: 'Cy' }) }
const sendMessage = vi.fn(async (): Promise<string | undefined> => undefined)
const sendAttachments = vi.fn(async (): Promise<string | undefined> => undefined)
let cases = 0, open: (chatId: string) => void, signIn: (accountId: string) => void
const retracted = new Set<string>()
// What the signed-in account's draft stores hold now.
let storeNow: ReturnType<typeof useDraftStore> & ReturnType<typeof useDraftAttachmentsStore>
// Only the cases that read a notice draw the app's notice strip.
let toasts = false
const said = vi.fn()

function UnsentNotices({ account }: { account: string }) {
  useUnsentNotices(account)
  return null
}

/** As in the app (App.tsx, the gate keyed by account), another account builds the chat store anew. */
function Panel(props: { mobile: boolean; main: string }) {
  const [account, setAccount] = useState('user-1')
  signIn = setAccount
  return <AccountPanel key={account} account={account} {...props} />
}

/** The panel over the draft stores a signed-in account has: what they keep outlives the panel. */
function AccountPanel({ account, mobile, main }: { account: string; mobile: boolean; main: string }) {
  const [chatId, setChatId] = useState(main)
  open = setChatId
  const drafts = { ...useDraftStore(account), ...useDraftAttachmentsStore() }
  storeNow = drafts
  const messages = chatId === main ? [message({ id: `${main}-from-bo`, chat_id: main, sender_user_id: 'peer', content: 'for you only', is_whisper: true, to_user_ids: ['user-1'] }),
    message({ id: `${main}-from-cy`, chat_id: main, seq: 2, sender_user_id: 'cy', content: 'for everyone' })]
    .map(one => retracted.has(one.id) ? { ...one, content: '', retracted_at: '2026-12-25T00:00:00Z' } : one) : []
  const surface = <ChatAreaPanel mobile={mobile} />
  return <ChatStoreProvider value={{ ...chatStore(), ...drafts, identitiesById, messages, sendMessage, sendAttachments, activeChatId: chatId, activeChat: chat({ id: chatId, kind: 'group', name: chatId }) }}>
    <UnsentNotices account={account} />
    <ImagePreviewProvider>{mobile ? <PhoneViewportShell mobile style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>{surface}</PhoneViewportShell> : surface}</ImagePreviewProvider>
  </ChatStoreProvider>
}

let harness: ReturnType<typeof createReactHarness> | undefined
const unmount = () => { harness?.cleanup(); harness = undefined }
afterEach(() => { unmount(); toast.dismiss(); toasts = false; roster.snapshot = null; said.mockReset(); sendMessage.mockReset(); sendAttachments.mockReset(); document.documentElement.removeAttribute('data-phone-shell') })

async function mount(mobile: boolean, main: string) {
  await page.viewport(mobile ? 390 : 1280, mobile ? 844 : 790)
  setLocalePreference('zh-CN')
  if (mobile) document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', background: 'var(--bg)' })
  await renderWithAppProviders(harness, <LocalizationProvider><Panel mobile={mobile} main={main} />{toasts ? <NoticeHost /> : null}</LocalizationProvider>, { toast: said })
  await until('the chat is shown', () => !!editor() && document.body.textContent!.includes('for you only'))
}

const editor = () => document.querySelector<HTMLElement>('[contenteditable="true"]')
const whisperBar = () => document.querySelector('[data-testid="composer-whisper"]')?.textContent ?? ''
const quoteBar = () => document.querySelector('[data-testid="composer-quote"], [data-testid="phone-composer-quote"]')?.textContent ?? ''

const bubbleOf = (text: string) => [...document.querySelectorAll<HTMLElement>('[data-testid="message-bubble-action-target"]')].find(one => one.textContent!.includes(text))!

async function replyToTheWhisper(text = 'for you only') {
  const bubble = bubbleOf(text)
  bubble.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: bubble.getBoundingClientRect().top + 8 }))
  const item = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.textContent!.trim() === '回复')
  await until('the menu offers reply', () => !!item())
  await userEvent.click(item()!)
  await until('the reply is in the draft', () => !!quoteBar())
}

/** `nth`: whose avatar, in the order the two spoke. */
async function whisperFromTheMemberCard(nth = 0) {
  const avatar = () => document.querySelectorAll<HTMLElement>(`[data-testid="${AUTOMATION_TEST_IDS.messageAvatarProfileButton}"]`)[nth]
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

async function restart(main: string) {
  await new Promise(done => setTimeout(done, 600))
  unmount()
  await mount(false, main)
  await until('the words are back', () => editor()?.textContent?.includes('留着') === true)
}
const cancelQuote = () => userEvent.click(page.getByRole('button', { name: '取消回复' }))
const goPublic = () => userEvent.click(page.getByRole('button', { name: '改为公开发送' }))

async function sent(words: string) {
  await send(false)
  await until('it is sent', () => sendMessage.mock.calls.length > 0)
  expect(sendMessage.mock.calls.at(-1)).toEqual([words, expect.anything()])
  return (sendMessage.mock.calls.at(-1) as unknown as [string, { isWhisper?: boolean; toUserIds?: string[]; replyToMessageId?: string }])[1]
}

it('goes to whom the draft was last changed to, after a restart', async () => {
  const main = `changed-${++cases}`
  await mount(false, main)
  await replyToTheWhisper()
  await write('留着')
  await cancelQuote()
  await whisperFromTheMemberCard(1)
  await restart(main)
  expect(whisperBar()).toContain('悄悄话给 Cy')
  expect(quoteBar()).toBe('')
  const options = await sent('留着')
  expect(options).toMatchObject({ isWhisper: true, toUserIds: ['cy'] })
  expect(options.replyToMessageId).toBeFalsy()
})

it.each(['whisper', 'quote'] as const)('stays without the %s that was taken off, after a restart', async what => {
  const main = `off-${++cases}`
  await mount(false, main)
  if (what === 'whisper') await whisperFromTheMemberCard()
  else await replyToTheWhisper('for everyone')
  await write('留着')
  if (what === 'whisper') await goPublic()
  else await cancelQuote()
  await restart(main)
  expect(whisperBar()).toBe('')
  expect(quoteBar()).toBe('')
  const options = await sent('留着')
  expect(options.isWhisper).toBeFalsy()
  expect(options.replyToMessageId).toBeFalsy()
})

it('does not come back onto the next words once sent', async () => {
  const main = `spent-${++cases}`
  await mount(false, main)
  // A quote and a chosen recipient together: taking one off leaves a stored entry that still has the other.
  await replyToTheWhisper('for everyone')
  await whisperFromTheMemberCard(1)
  await write('留着')
  expect(await sent('留着')).toMatchObject({ isWhisper: true, toUserIds: ['cy'], replyToMessageId: `${main}-from-cy` })
  sendMessage.mockClear()
  await new Promise(done => setTimeout(done, 600))
  unmount()
  await mount(false, main)
  expect(whisperBar()).toBe('')
  expect(quoteBar()).toBe('')
  await write('下一条')
  const options = await sent('下一条')
  expect(options.isWhisper).toBeFalsy()
  expect(options.replyToMessageId).toBeFalsy()
})

it('is still a whisper when the stored draft was dropped over the cap and typed on', async () => {
  const main = `dropped-${++cases}`
  await mount(false, main)
  await replyToTheWhisper()
  await write('留')
  // Thirty-two newer drafts push this one out of the table.
  act(() => { for (let i = 0; i < 32; i++) writeChatDraft('user-1', `${main}-newer-${i}`, { text: 'x' }) })
  // No second click: two this close select the word.
  await userEvent.keyboard('着')
  await restart(main)
  expect(whisperBar()).toContain('悄悄话给 Bo')
  expect(await sent('留着')).toMatchObject({ isWhisper: true, toUserIds: ['peer'], replyToMessageId: `${main}-from-bo` })
})

/** What the disk holds of a chat’s draft (web and phone keep the table in localStorage). */
const onDisk = (chatId: string) => Object.entries(localStorage).filter(([key]) => key.includes(`/${chatId}/draft`)).map(([, value]) => String(value)).join('')

it.each(matrix)('a whisper reply made public stays public after $how (phone: $mobile)', async ({ mobile, how }) => {
  const main = `public-${++cases}`
  await mount(mobile, main)
  await replyToTheWhisper()
  await write('留着')
  await goPublic()
  await leave[how](mobile, main)
  expect(whisperBar()).toBe('')
  expect(quoteBar()).toContain('for you only')
  await send(mobile)
  await until('it is sent', () => sendMessage.mock.calls.length === 1)
  expect((sendMessage.mock.calls[0] as unknown as [string, { isWhisper?: boolean }])[1].isWhisper).toBeFalsy()
})

it('stores none of the quoted words: they are read from the message as it now is', async () => {
  const main = `words-${++cases}`
  await mount(false, main)
  await replyToTheWhisper()
  await write('留着')
  await new Promise(done => setTimeout(done, 600))
  expect(onDisk(main)).toContain(`${main}-from-bo`)
  expect(onDisk(main)).not.toContain('for you only')
  unmount()
  retracted.add(`${main}-from-bo`)
  harness = undefined
  await page.viewport(1200, 790)
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', background: 'var(--bg)' })
  await renderWithAppProviders(harness, <LocalizationProvider><Panel mobile={false} main={main} /></LocalizationProvider>)
  await until('the words are back', () => editor()?.textContent?.includes('留着') === true)
  expect(quoteBar()).not.toContain('for you only')
  expect(whisperBar()).toContain('悄悄话给 Bo')
  expect(await sent('留着')).toMatchObject({ isWhisper: true, toUserIds: ['peer'], replyToMessageId: `${main}-from-bo` })
})

it('never keeps a stored copy for another audience than the draft’s', () => {
  const main = `huge-${++cases}`
  writeChatDraft('user-1', main, { text: 'public words' })
  expect(onDisk(main)).toContain('public words')
  writeChatDraft('user-1', main, { text: 'long'.repeat(30_000), whisper: 'peer' })
  expect(onDisk(main)).toBe('')
})

const failureNotice = () => [...document.querySelectorAll<HTMLElement>('[data-sonner-toast]')].find(one => one.textContent!.includes('放回输入框'))
const putBack = () => userEvent.click([...failureNotice()!.querySelectorAll<HTMLElement>('button')].find(one => one.textContent!.trim() === '放回输入框')!)

it.each([false, true])('files that fail after the box was given another audience wait in the notice until put back (phone: %s)', async (mobile) => {
  const main = `moved-${++cases}`
  let fail!: (error: Error) => void
  sendAttachments.mockImplementationOnce(() => new Promise<string | undefined>((_, reject) => { fail = reject }))
  toasts = true
  await mount(mobile, main)
  await replyToTheWhisper()
  await userEvent.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, new File(['numbers'], 'numbers.txt', { type: 'text/plain' }))
  await write('留着')
  await send(mobile)
  await until('the files are on their way', () => sendAttachments.mock.calls.length === 1)
  // What the box says while they travel is what the next words will get.
  expect([whisperBar(), quoteBar()]).toEqual(['', ''])
  await whisperFromTheMemberCard(1)
  await write('给另一个人')
  await act(async () => fail(new Error('upload refused')))
  await until('the failed words are shown', () => !!failureNotice()?.textContent!.includes('留着'))
  // It stands above the line that says whom the next words go to, and that line's way out stays clickable.
  const exit = () => page.getByRole('button', { name: '改为公开发送' }).element() as HTMLElement
  await until('the notice leaves the recipient in sight', () => failureNotice()!.getBoundingClientRect().bottom
    <= document.querySelector('[data-testid="composer-whisper"]')!.getBoundingClientRect().top)
  const at = exit().getBoundingClientRect()
  expect(exit().contains(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2))).toBe(true)
  // It does not go away by itself, and cannot be put into a box that is for someone else.
  await new Promise(done => setTimeout(done, 7_000))
  await putBack()
  await new Promise(done => setTimeout(done, 400))
  expect(failureNotice()?.textContent).toContain('留着')
  expect(editor()!.textContent).toBe('给另一个人')
  expect(whisperBar()).toContain('悄悄话给 Cy')
  await send(mobile)
  await until('the new words are sent', () => sendMessage.mock.calls.length === 1)
  expect(sendMessage).toHaveBeenCalledWith('给另一个人', expect.objectContaining({ isWhisper: true, toUserIds: ['cy'] }))
  // Put back from another chat: it goes to the chat it came from.
  await act(async () => open(`${main}-other`))
  await until('the other chat is shown', () => !whisperBar() && !quoteBar())
  await putBack()
  expect(editor()!.textContent).toBe('')
  await act(async () => open(main))
  await until('the words are back', () => editor()?.textContent?.includes('留着') === true)
  expect(whisperBar()).toContain('悄悄话给 Bo')
  expect(quoteBar()).toContain('for you only')
  await send(mobile)
  await until('the files are sent again', () => sendAttachments.mock.calls.length === 2)
  expect(sendAttachments.mock.calls[1]).toEqual([[expect.objectContaining({ name: 'numbers.txt' })], expect.objectContaining({ isWhisper: true, toUserIds: ['peer'], replyToMessageId: `${main}-from-bo` })])
}, 30_000)

it.each([false, true])('what could not be put back is shown only to the account that wrote it (phone: %s)', async (mobile) => {
  const main = `account-${++cases}`
  let fail!: (error: Error) => void
  sendAttachments.mockImplementationOnce(() => new Promise<string | undefined>((_, reject) => { fail = reject }))
  toasts = true
  roster.snapshot = { humans: ['user-1', 'peer', 'cy'].map(id => ({ id, role: 'member', type: 'human', account_status: null })), agents: [] }
  await mount(mobile, main)
  await userEvent.click(editor()!)
  await userEvent.keyboard('@')
  await until('the member can be named', () => page.getByRole('option', { name: /Bo/ }).elements().length === 1)
  await page.getByRole('option', { name: /Bo/ }).click()
  await replyToTheWhisper()
  await userEvent.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, new File(['numbers'], 'numbers.txt', { type: 'text/plain' }))
  // The space is typed: a click back into the box can put the caret right against the name.
  await write(' 留着')
  await send(mobile)
  await until('the files are on their way', () => sendAttachments.mock.calls.length === 1)
  const shown = () => [...document.querySelectorAll('[data-sonner-toast]')].map(one => one.textContent).join()
  // It fails under another account: nothing of it is shown there.
  await act(async () => signIn('user-2'))
  await act(async () => fail(new Error('upload refused')))
  await new Promise(done => setTimeout(done, 400))
  expect(shown()).not.toMatch(/留着|numbers/)
  await act(async () => signIn('user-1'))
  await until('its account is told', () => !!failureNotice()?.textContent!.includes('留着'))
  await act(async () => signIn('user-2'))
  await until('it leaves with the account', () => !/留着|numbers/.test(shown()))
  await act(async () => signIn('user-1'))
  await until('it is back with the account', () => !!failureNotice()?.textContent!.includes('留着'))
  await putBack()
  await until('the words are back', () => editor()?.textContent?.includes('留着') === true)
  expect(editor()!.textContent).toContain('@Bo')
  await until('the @ pick is back in the draft', () => onDisk(main).includes('"mentions":[{"userId":"peer"'))
  expect(whisperBar()).toContain('悄悄话给 Bo')
  expect(quoteBar()).toContain('for you only')
  await send(mobile)
  await until('the files are sent again', () => sendAttachments.mock.calls.length === 2)
  expect(sendAttachments.mock.calls[1]).toEqual([[expect.objectContaining({ name: 'numbers.txt' })], expect.objectContaining({ isWhisper: true, toUserIds: ['peer'], replyToMessageId: `${main}-from-bo` })])
  // Put back once: switching accounts does not raise it again.
  await act(async () => signIn('user-2'))
  await act(async () => signIn('user-1'))
  await new Promise(done => setTimeout(done, 400))
  expect(failureNotice()).toBeUndefined()
}, 30_000)

it.each([false, true])('a failed send gives the quote back without taking focus (phone: %s)', async (mobile) => {
  const main = `quiet-${++cases}`
  let fail!: (error: Error) => void
  sendAttachments.mockImplementationOnce(() => new Promise<string | undefined>((_, reject) => { fail = reject }))
  await mount(mobile, main)
  await replyToTheWhisper()
  await userEvent.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, new File(['numbers'], 'numbers.txt', { type: 'text/plain' }))
  await write('留着')
  await send(mobile)
  await until('the files are on their way', () => sendAttachments.mock.calls.length === 1)
  await new Promise(done => setTimeout(done, 400))
  ;(document.activeElement as HTMLElement).blur()
  await act(async () => fail(new Error('upload refused')))
  await until('the quote is back', () => !!quoteBar())
  await new Promise(done => setTimeout(done, 400))
  expect(document.activeElement).not.toBe(editor())
})

it.each([false, true])('a reply to one person’s whisper is dropped when another is picked (phone: %s)', async (mobile) => {
  const main = `repick-${++cases}`
  await mount(mobile, main)
  await replyToTheWhisper()
  await whisperFromTheMemberCard(0)
  // The same person has read it: the reply stays.
  expect(quoteBar()).toContain('for you only')
  await whisperFromTheMemberCard(1)
  await until('the box says Cy', () => whisperBar().includes('Cy'))
  expect(quoteBar()).toBe('')
  await write('留着')
  await send(mobile)
  await until('it is sent', () => sendMessage.mock.calls.length === 1)
  expect(sendMessage).toHaveBeenCalledWith('留着', expect.objectContaining({ isWhisper: true, toUserIds: ['cy'] }))
  expect((sendMessage.mock.calls[0] as unknown as [string, { replyToMessageId?: string }])[1].replyToMessageId).toBeFalsy()
})

it.each([false, true])('cancelling a reply to a whisper keeps whom the words are for (phone: %s)', async (mobile) => {
  const main = `kept-${++cases}`
  await mount(mobile, main)
  await replyToTheWhisper()
  await write('留着')
  await cancelQuote()
  expect(quoteBar()).toBe('')
  expect(whisperBar()).toContain('悄悄话给 Bo')
  await send(mobile)
  await until('it is sent', () => sendMessage.mock.calls.length === 1)
  expect(sendMessage).toHaveBeenCalledWith('留着', expect.objectContaining({ isWhisper: true, toUserIds: ['peer'] }))
  expect((sendMessage.mock.calls[0] as unknown as [string, { replyToMessageId?: string }])[1].replyToMessageId).toBeFalsy()
})

it('a whisper that arrives leaves no audience behind for what was typed while it travelled', async () => {
  const main = `travelling-${++cases}`
  let arrive!: () => void
  sendMessage.mockImplementationOnce(() => new Promise<string | undefined>(done => { arrive = () => done(undefined) }))
  await mount(false, main)
  await whisperFromTheMemberCard()
  await write('悄悄的')
  await send(false)
  await until('it is on its way', () => sendMessage.mock.calls.length === 1)
  expect(whisperBar()).toBe('')
  await write('大家好')
  await act(async () => arrive())
  expect(whisperBar()).toBe('')
  expect((await sent('大家好')).isWhisper).toBeFalsy()
})

it.each(matrix)('a quote that comes with the draft takes no focus after $how (phone: $mobile)', async ({ mobile, how }) => {
  const main = `focus-${++cases}`
  await mount(mobile, main)
  await replyToTheWhisper()
  await until('picking a quote goes to the box', () => document.activeElement === editor())
  await write('留着')
  ;(document.activeElement as HTMLElement).blur()
  await leave[how](mobile, main)
  await new Promise(done => setTimeout(done, 400))
  expect(quoteBar()).toContain('for you only')
  expect(document.activeElement).not.toBe(editor())
})

/** The real viewer: a picture of Bo's whisper, its editor, Done. */
async function annotateBosPicture(main: string) {
  publishRendererSession('SIGNED_IN', { user: { id: 'user-1' }, access_token: 'test-token' } as never)
  Object.assign(chatService, { getMessageById: async () => message({ id: `${main}-from-bo`, chat_id: main, sender_user_id: 'peer', is_whisper: true, to_user_ids: ['user-1'] }) })
  const picture = new OffscreenCanvas(600, 360)
  picture.getContext('2d')!.fillRect(0, 0, 600, 360)
  const url = URL.createObjectURL(await picture.convertToBlob())
  const placed = vi.fn()
  const listen = (event: Event) => placed((event as CustomEvent).detail)
  window.addEventListener(APP_COMPOSE_EVENT, listen)
  await act(async () => openImageViewer([{ url, size: { width: 600, height: 360 }, alt: 'source', source: { chatId: main, messageId: `${main}-from-bo` } }], 0))
  await page.getByTestId('image-preview-edit').click()
  await page.getByRole('button', { name: '完成', exact: true }).click()
  // The viewer hangs off the page's body: it is closed, or it covers the next case.
  const close = async () => {
    window.removeEventListener(APP_COMPOSE_EVENT, listen)
    for (let i = 0; i < 5 && document.querySelector('.gg-image-viewer'); i++) {
      await userEvent.keyboard('{Escape}')
      await new Promise(done => setTimeout(done, 200))
    }
    expect(document.querySelector('.gg-image-viewer')).toBeNull()
    publishRendererSession('SIGNED_OUT', null)
  }
  return { placed, close }
}
const editorAlert = () => document.querySelector('.ia-error')?.textContent ?? ''

it.each([
  { box: 'words for everyone', mobile: false }, { box: 'words for everyone', mobile: true },
  { box: 'words whispered to Cy', mobile: false }, { box: 'a comment alone', mobile: false },
])('a whisper’s picture stays in the editor when the box holds $box (phone: $mobile)', async ({ box, mobile }) => {
  const main = `held-${++cases}`
  publishRendererSession('SIGNED_IN', { user: { id: 'user-1' } } as never)
  await mount(mobile, main)
  if (box === 'words whispered to Cy') await whisperFromTheMemberCard(1)
  if (box === 'a comment alone') await act(async () => { sessionAnnotations.forConversation({ kind: 'chat', chatId: main }).add({ kind: 'message', messageId: `${main}-from-cy`, authorId: 'cy', authorName: 'Cy', text: 'for everyone', annotation: 'why' } as never) })
  else await write('留着')
  // The store draws typed words a moment after the box does.
  if (box !== 'a comment alone') await until('the words are in the draft', () => storeNow.drafts[main] === '留着')
  const before = { words: editor()!.textContent, whisper: whisperBar() }
  const viewer = await annotateBosPicture(main)
  try {
    await until('the editor says why', () => !!editorAlert())
    expect(editorAlert()).toBe(box === 'words whispered to Cy' ? '框里有写给 Cy 的内容，先发出或清掉再放' : '框里有公开的内容，先发出或清掉再放')
    expect(viewer.placed).not.toHaveBeenCalled()
    expect(document.querySelector('.ia-plane')).not.toBeNull()
    expect({ words: editor()!.textContent, whisper: whisperBar() }).toEqual(before)
    expect(storeNow.draftAttachments[main] ?? []).toEqual([])
    await page.screenshot({ path: `__screenshots__/annotated-whisper-held-${mobile ? 'phone' : 'desktop'}-${cases}.png` })
  } finally { await viewer.close() }
})

it.each(['an empty box', 'a box already whispered to Bo'])('a whisper’s picture goes into %s, addressed to the same member', async (box) => {
  const main = `placed-${++cases}`
  await mount(false, main)
  if (box !== 'an empty box') { await whisperFromTheMemberCard(0); await write('留着'); await until('the words are in the draft', () => storeNow.drafts[main] === '留着') }
  const viewer = await annotateBosPicture(main)
  try {
    await until('the picture is handed to the composer', () => viewer.placed.mock.calls.length === 1)
    expect(viewer.placed.mock.calls[0][0]).toMatchObject({ chatId: main, whisperTo: 'peer', images: [expect.objectContaining({ type: 'image/png' })] })
  } finally { await viewer.close() }
})

it.each([false, true])('a picture only for Bo is not sent to anyone else (phone: %s)', async (mobile) => {
  const main = `only-${++cases}`
  await mount(mobile, main)
  const pixels = new OffscreenCanvas(20, 20)
  pixels.getContext('2d')!.fillRect(0, 0, 20, 20)
  const file = new File([await pixels.convertToBlob()], 'marked.png', { type: 'image/png' })
  await act(async () => {
    storeNow.setDraftAttachments(main, [{ id: 'marked', file, kind: 'image', onlyTo: 'peer' }])
    storeNow.setDraftWhisper(main, 'peer')
  })
  await until('it is addressed to Bo', () => !!whisperBar())
  if (!mobile) {
    // Edited where it sits in the box, it is still only for Bo.
    await userEvent.click(document.querySelector<HTMLElement>('[data-inline-image-id="marked"]')!)
    await page.getByTestId('image-preview-edit').click()
    await page.getByRole('button', { name: '完成', exact: true }).click()
    await until('the edited picture took its place', () => storeNow.draftAttachments[main]?.[0]?.file !== file)
    expect(storeNow.draftAttachments[main][0]).toMatchObject({ id: 'marked', onlyTo: 'peer' })
    for (let i = 0; i < 5 && document.querySelector('.gg-image-viewer'); i++) {
      await userEvent.keyboard('{Escape}')
      await new Promise(done => setTimeout(done, 200))
    }
    expect(document.querySelector('.gg-image-viewer')).toBeNull()
  }
  await goPublic()
  await send(mobile)
  await until('the reason is said', () => said.mock.calls.length === 1)
  expect(said).toHaveBeenCalledWith('框里有一张只能发给 Bo 的图：移除它，或改回发给 TA', 'info')
  expect(sendAttachments).not.toHaveBeenCalled()
  expect(storeNow.draftAttachments[main]).toHaveLength(1)
  await page.screenshot({ path: `__screenshots__/annotated-whisper-not-sent-${mobile ? 'phone' : 'desktop'}.png` })
  await whisperFromTheMemberCard(0)
  await send(mobile)
  await until('it goes to Bo', () => sendAttachments.mock.calls.length === 1)
  expect(sendAttachments.mock.calls[0]).toEqual([[expect.any(File)], expect.objectContaining({ isWhisper: true, toUserIds: ['peer'] })])
})
