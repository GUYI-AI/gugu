import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ComposerNotificationControl } from '@/components/chat/ComposerNotificationControl'
import { notificationAudience } from '@/components/chat/notificationAudience'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { readDevicePreferences, writeDevicePreferences } from '@/lib/devicePreferences'
import { followRendererSession } from '@/lib/replica'
import { ownSettings } from '@/lib/ownSettings'
import { publishRendererSession } from '@/lib/sessionPublication'
import { UI_EVENTS } from '@/lib/uiEvents'
import { sessionAnnotations } from '@renderer/features/sessions/annotations/session-annotations'
import { ThemeProvider } from '@/store/theme'
import { writeThemePreference } from '@renderer/lib/theme/host-theme'
import { groupFileLink } from '@gugu/core/shared/ui/guguLink'
import type { Session } from '@supabase/supabase-js'
import type { ChatMessageComposerProps } from '@/components/chat/chatComposerModels'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { answerRest } from '../../../../../../../tests/support/answerRest'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

const members = Array.from({ length: 7 }, (_, i) => ({ id: `notification-agent-${i}`, name: `Agent ${i}`, type: 'agent' as const }))
const agents: GroupAgentItem[] = members.map(member => ({ id: member.id, type: 'agent', role: 'member', account_status: 'active',
  listen_mode: 'active', }))
let harness: ReturnType<typeof createReactHarness>
let preferences: ReturnType<typeof readDevicePreferences>
const send = vi.fn<ChatMessageComposerProps['onSend']>(async () => {})
const attach = vi.fn<NonNullable<ChatMessageComposerProps['onSendAttachments']>>(async () => {})
// The explanation's "seen" is a key of the account's own `user` settings row (lib/composerNotificationIntro), which the
// replica holds for the signed-in account: sign `user-1` in before the replica module loads.
const account = vi.hoisted(() => (localStorage.setItem('gugu.readModel.v1.account', 'user-1'), { row: {} as Record<string, unknown>, writes: [] as unknown[] }))
vi.mock('@gugu/core/cloud/userSettings', async (original) => ({ ...await original<object>(),
  readUserSettingsConfig: async () => account.row,
  updateUserSettingsKey: async (_client: unknown, userId: string, scope: string, key: string, edit: (value: unknown) => unknown) => {
    account.row = { ...account.row, [key]: edit(account.row[key]) }; account.writes.push(account.row[key])
    return { user_id: userId, scope, config: account.row, version: account.writes.length }
  } }))

answerRest({ contact_overrides: () => [], 'rpc/get_agent_presence_batch': () => ({ results: {} }) })
// Presentation fixture: the backend contract tests compare these IDs with recorded calls and wakes.
// The composer also asks how large a file may be; the calls counted here are the recipient lookups.
vi.mock('@/lib/files/fileSizeLimit', () => ({ useFileSizeLimit: () => undefined }))
const audienceRpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', async original => ({
  ...await original<typeof import('@/lib/supabase')>(),
  chatDb: { rpc: audienceRpc },
}))

function mockAudience(roster: GroupAgentItem[] | null) {
  const active = roster?.filter(agent => agent.listen_mode === 'active').map(agent => agent.id) ?? []
  audienceRpc.mockImplementation((name: string, args: { p_to_user_ids: string[] | null; p_reply_to_message_id: string | null }) => {
    if (name !== 'preview_message_notifications') throw new Error('Unexpected RPC: ' + name)
    const addressed = args.p_to_user_ids ?? (args.p_reply_to_message_id ? [members[2].id] : null)
    return Promise.resolve({ data: { directed: !!addressed, everyone: false, everyoneAccepted: false,
      activeIds: active, agentIds: members.map(member => member.id), rawActiveCount: active.length,
      blockedCount: 0, recipientIds: addressed ?? active }, error: null })
  })
}

async function mount(roster: GroupAgentItem[] | null = agents, quote?: ChatMessageComposerProps['quoteContent'],
  props?: Pick<ChatMessageComposerProps, 'chatId' | 'onSendAttachments' | 'groupMembers' | 'isGroupChat'>) {
  mockAudience(roster)
  await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider><ChatMessageComposer chatId="notification-room" currentUserId="user-1"
    isGroupChat groupMembers={members} groupAgents={roster} quoteContent={quote} onSend={send} {...props} /></LocalizationProvider></ThemeProvider>)
}
async function type(text = 'hello') {
  const input = page.getByTestId('chat-composer')
  await input.click(); await userEvent.type(input, text)
  return input
}
const label = () => page.getByTestId('composer-notification').element().querySelector('.composer-notification-label')!

beforeEach(async () => {
  followRendererSession('SIGNED_IN', 'user-1')
  audienceRpc.mockClear()
  preferences = readDevicePreferences()
  writeDevicePreferences({ composerListeningHint: true, composerMentionHint: true, composerListeningIntroSeen: false })
  account.row = { composerNotificationIntro: 'seen' }; account.writes = []; ownSettings.set(['user'], account.row)
  setLocalePreference('zh-CN'); await page.viewport(1100, 760)
  harness = createReactHarness(); harness.container.style.cssText = 'position:absolute;left:24px;top:340px;width:894px'
  send.mockClear(); attach.mockClear()
})
afterEach(() => {
  harness.cleanup(); writeDevicePreferences(preferences)
  publishRendererSession('SIGNED_OUT', null)
  document.documentElement.removeAttribute('data-phone-shell')
})

vi.mock('@/components/chat/ComposerNotificationControl', async original => {
  const actual = await original<typeof import('@/components/chat/ComposerNotificationControl')>()
  return { ...actual, ComposerNotificationControl: vi.fn(actual.ComposerNotificationControl) }
})

it('keeps ordinary typing out of the recipient control but updates a typed mention', async () => {
  await mount()
  await type('hello')
  await until('the normal audience is visible', () => page.getByTestId('composer-notification').elements().length === 1)
  vi.mocked(ComposerNotificationControl).mockClear()
  await userEvent.keyboard(' world')
  expect(ComposerNotificationControl).not.toHaveBeenCalled()
  await userEvent.keyboard(' @Agent 2 ')
  await until('the named recipient appears', () => label().textContent?.includes('Agent 2') === true)
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await until('the complete draft was sent', () => send.mock.calls.length === 1)
  expect(send.mock.calls[0][0]).toBe('hello world @Agent 2')
  expect(send.mock.calls[0][1]?.toUserIds).toEqual([members[2].id])
})

it('shows nothing before input or while the roster is unread', async () => {
  await mount(null); await type()
  expect(page.getByTestId('composer-notification').elements()).toHaveLength(0)
})
it.each([894, 480, 358])('uses five or three visible avatars without overflow at %i px', async width => {
  harness.container.style.width = `${width}px`
  await mount()
  expect(page.getByTestId('composer-notification').elements()).toHaveLength(0)
  await type()
  await until('active notification hint', () => page.getByTestId('composer-notification').elements().length === 1)
  expect(label().textContent).toBe('通知 7 个智能体')
  const visible = [...harness.container.querySelectorAll<HTMLElement>('.composer-notification-avatar')].filter(el => getComputedStyle(el).display !== 'none')
  expect(visible).toHaveLength(width > 600 ? 5 : 3)
  const notification = page.getByTestId('composer-notification').element().getBoundingClientRect()
  const sendBox = page.getByRole('button', { name: '发送消息', exact: true }).element().getBoundingClientRect()
  expect(notification.right).toBeLessThanOrEqual(sendBox.left)
  expect(sendBox.right).toBeLessThanOrEqual(harness.container.getBoundingClientRect().right)
})
it.each([['active', '通知 7 个智能体'], ['passive', '不通知智能体']] as const)('a phone draft in a group of %s agents says "%s" without changing delivery', async (mode, says) => {
  await page.viewport(390, 760)
  await mount(agents.map(agent => ({ ...agent, listen_mode: mode })), undefined, { chatId: `signed-recipient-${mode}` })
  expect(page.getByTestId('composer-notification').elements()).toHaveLength(0)
  await type('你好')
  await until('who the draft notifies is drawn', () => page.getByTestId('composer-notification').elements().length === 1)
  expect(label().textContent).toBe(says)
  // The words give the number; the key row has no width for a "+4" beside them.
  expect([...harness.container.querySelectorAll('.composer-notification-more')].filter(more => more.checkVisibility())).toEqual([])
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await until('the real submit flow completed', () => send.mock.calls.length === 1)
  expect(send.mock.calls[0][1]).toMatchObject({ toUserIds: [] })
  await until('a sent draft notifies no one', () => page.getByTestId('composer-notification').elements().length === 0)
})

it('a phone draft for everyone says so', async () => {
  await page.viewport(390, 760)
  await mount(agents, undefined, { chatId: 'signed-recipient-everyone' })
  audienceRpc.mockResolvedValue({ data: { directed: true, everyone: true, everyoneAccepted: true, recipientIds: members.map(member => member.id),
    activeIds: [], agentIds: members.map(member => member.id), rawActiveCount: 0, blockedCount: 0 }, error: null })
  await type('你好')
  await until('who the draft notifies is drawn', () => page.getByTestId('composer-notification').elements().length === 1)
  expect(label().textContent).toBe('通知所有人')
})

it('a phone draft for everyone that reaches no agent does not count zero of them', async () => {
  await page.viewport(390, 760)
  await mount([], undefined, { chatId: 'signed-recipient-everyone-quiet', groupMembers: [...members, { id: 'kim', name: 'Kim', type: 'human' }] })
  audienceRpc.mockResolvedValue({ data: { directed: true, everyone: true, everyoneAccepted: false, recipientIds: ['kim'],
    activeIds: [], agentIds: [], rawActiveCount: 0, blockedCount: 0 }, error: null })
  await type('你好')
  await until('who the draft notifies is drawn', () => page.getByTestId('composer-notification').elements().length === 1)
  expect(label().textContent).toBe('不通知智能体')
  await userEvent.click(label())
  await until('the list', () => page.getByTestId('composer-notification-list').elements().length === 1)
  expect(page.getByTestId('composer-notification-list').element().textContent).toBe('没有可通知的智能体')
})

it.each([['no members are read yet', null], ['the members read so far lack them', agents]] as const)('a phone draft that reaches someone new holds its row while %s', async (_when, roster) => {
  await page.viewport(390, 760)
  const chatId = `signed-recipient-late-${roster ? 'read' : 'unread'}`, late = { id: 'late', name: 'Late', type: 'agent' as const }
  const answer = { data: { directed: false, everyone: false, everyoneAccepted: false, recipientIds: ['late'],
    activeIds: ['late'], agentIds: ['late'], rawActiveCount: 1, blockedCount: 0 }, error: null }
  await mount(roster && [...roster], undefined, { chatId })
  audienceRpc.mockResolvedValue(answer)
  await type('你好')
  await until('the answer is here', () => notificationAudience.peek(chatId, null, null, null).state === 'value')
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  expect(page.getByTestId('composer-notification-pending').elements()).toHaveLength(1)
  await mount([...roster ?? [], { id: 'late', type: 'agent', role: 'member', account_status: 'active', listen_mode: 'active' }], undefined, { chatId, groupMembers: [...members, late] })
  await until('who the draft notifies is drawn', () => page.getByTestId('composer-notification').elements().length === 1)
  expect(label().textContent).toBe('通知 1 个智能体')
})

it.each([
  ['someone else', { sender_user_id: members[2].id, to_user_ids: null }, 1],
  ['your own message to someone', { sender_user_id: 'user-1', to_user_ids: [members[2].id] }, 1],
  ['your own message to no one', { sender_user_id: 'user-1', to_user_ids: null }, 0],
] as const)('with the listening hint off a phone reply to %s holds the row only if it is sure to name someone', async (_who, source, held) => {
  await page.viewport(390, 760)
  writeDevicePreferences({ composerListeningHint: false })
  const chatId = `signed-reply-${source.sender_user_id}-${held}`
  await mount(agents, { ...replyQuote, source: { ...source, to_user_ids: source.to_user_ids && [...source.to_user_ids], is_whisper: false } }, { chatId })
  audienceRpc.mockReturnValue(new Promise(() => {}))
  await type('好')
  await until('the recipients are being read', () => audienceRpc.mock.calls.some(call => call[0] === 'preview_message_notifications'))
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  expect(page.getByTestId('composer-notification-pending').elements()).toHaveLength(held)
})

it('a phone draft in a topic no agent has joined says none is notified, and offers the group\'s agents to mention', async () => {
  await page.viewport(390, 760)
  await mount([], undefined, { chatId: 'signed-recipient-topic' })
  await type('你好')
  await until('who the draft notifies is drawn', () => page.getByTestId('composer-notification').elements().length === 1)
  expect(label().textContent).toBe('不通知智能体')
  // Opened, it offers the agents of the group to mention.
  await userEvent.click(label())
  await until('the list', () => page.getByTestId('composer-notification-list').elements().length === 1)
  expect(page.getByTestId('composer-notification-list').element().textContent).toContain('没有主动收听的智能体，点一个 @ 它')
  expect(page.getByTestId('composer-notification-list').getByRole('listitem').elements()).toHaveLength(members.length)
  await page.getByTestId('composer-notification-list').getByRole('button', { name: '只通知 Agent 2', exact: true }).click()
  await until('the one picked is named', () => label()?.textContent === '只通知 Agent 2')
})

it('a phone draft in a one-to-one chat names no recipients and asks for none', async () => {
  await page.viewport(390, 760)
  await mount(agents, undefined, { chatId: 'signed-recipient-direct', isGroupChat: false })
  await type('你好')
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  expect(harness.container.querySelector('.composer-notification')).toBeNull()
  expect(audienceRpc).not.toHaveBeenCalled()
})

it('signed phone chat says nothing while the recipients are being looked up, in the row it holds for the answer', async () => {
  await page.viewport(347, 760)
  await mount(agents, undefined, { chatId: 'signed-recipient-pending' })
  audienceRpc.mockReturnValue(new Promise(() => {}))
  await type('你')
  await until('the recipients are being read', () => audienceRpc.mock.calls.some(call => call[0] === 'preview_message_notifications'))
  await until('the row is held', () => page.getByTestId('composer-notification-pending').elements().length === 1)
  expect(notificationAudience.peek('signed-recipient-pending', null, null, null).state).toBe('unknown')
  expect(page.getByTestId('composer-notification-pending').element().textContent).toBe('')
  expect(page.getByTestId('composer-notification-status').elements()).toHaveLength(0)
})

it('keeps an actual phone recipient error not drawn in the signed chat', async () => {
  await page.viewport(347, 760)
  await mount(agents, undefined, { chatId: 'signed-recipient-error' })
  audienceRpc.mockResolvedValue({ data: null, error: { code: '57014', message: 'Fixture preview unavailable' } })
  await type('需要检查')
  await until('real preview error exposed', () => notificationAudience.peek('signed-recipient-error', null, null, null).state !== 'unknown')
  await expect.element(page.getByTestId('composer-notification-status')).toBeVisible()
})

it('keeps an explicit phone reply recipient preview not drawn in the signed chat', async () => {
  await page.viewport(347, 760)
  await mount(agents, replyQuote, { chatId: 'signed-recipient-directed' })
  await type('review please')
  await until('directed preview still shown', () => page.getByTestId('composer-notification').elements().length === 1)
  expect(label().textContent).toBe('只通知 Agent 2')
})

it('opens a bounded list, inserts its row as a real mention, and preserves structural send recipients', async () => {
  await mount(); const input = await type()
  await expect.element(page.getByTestId('composer-notification')).toBeVisible()
  await userEvent.click(label())
  const list = page.getByTestId('composer-notification-list')
  await until('list opens', () => list.elements().length === 1)
  const box = list.element().querySelector<HTMLElement>('.composer-notification-list')!
  expect(box.clientHeight).toBeLessThanOrEqual(252)
  await list.getByRole('button', { name: '只通知 Agent 2', exact: true }).click()
  await until('member inserted', () => input.element().querySelector('[data-mention-id="notification-agent-2"]') !== null)
  await expect.element(page.getByText('只通知 Agent 2', { exact: true }).first()).toBeVisible()
  await until('list closes after mentioning', () => list.elements().length === 0)
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await until('sent to the selected member', () => send.mock.calls.length === 1)
  expect(send.mock.calls[0][1]?.toUserIds).toEqual(['notification-agent-2'])
})
it('lets an avatar mention its own person, and one token deletion restores the active-listener preview', async () => {
  await mount(); const input = await type()
  await page.getByRole('button', { name: '只通知 Agent 0', exact: true }).click()
  await until('avatar mention', () => label().textContent === '只通知 Agent 0')
  await input.click(); await userEvent.keyboard('{End}{Backspace}{Backspace}')
  await until('mention token removed whole', () => !input.element().querySelector('[data-mention-id]'))
  expect(label().textContent).toBe('通知 7 个智能体')
})
it('opens all agents when none are listening, and Escape closes the list', async () => {
  await mount(agents.map(agent => ({ ...agent, listen_mode: 'passive' }))); await type()
  await expect.element(page.getByText('不通知智能体', { exact: true })).toBeVisible()
  await expect.element(page.getByTestId('composer-notification')).toBeVisible()
  await userEvent.click(label())
  await until('passive list', () => page.getByTestId('composer-notification-list').elements().length === 1)
  expect(page.getByTestId('composer-notification-list').element().querySelectorAll('button')).toHaveLength(7)
  await userEvent.keyboard('{Escape}')
  await until('dismissed', () => page.getByTestId('composer-notification-list').elements().length === 0)
})
it('keeps the listening and mention preferences independent', async () => {
  await mount(); await type()
  writeDevicePreferences({ composerListeningHint: false })
  await until('listening hint disabled', () => page.getByTestId('composer-notification').elements().length === 0)
  writeDevicePreferences({ composerListeningHint: true })
  await until('listening hint returns', () => page.getByTestId('composer-notification').elements().length === 1)
  await page.getByRole('button', { name: '只通知 Agent 0', exact: true }).click()
  writeDevicePreferences({ composerMentionHint: false })
  await until('mention hint disabled', () => page.getByTestId('composer-notification').elements().length === 0)
})
it('explains active listening once without stealing the editor focus', async () => {
  account.row = {}; ownSettings.set(['user'], account.row)
  await mount(); const input = await type()
  await until('explanation opens', () => page.getByTestId('composer-notification-intro').elements().length === 1)
  expect(document.activeElement).toBe(input.element())
  await page.getByRole('button', { name: '知道了', exact: true }).click()
  await until('explanation acknowledged', () => page.getByTestId('composer-notification-intro').elements().length === 0)
  await until('stored on the account', () => account.writes.length === 1)
  expect(account.row.composerNotificationIntro).toBe('seen')
})
it('lets the first mention candidate take priority over the listening explanation', async () => {
  account.row = {}; ownSettings.set(['user'], account.row)
  setLocalePreference('en-US')
  await page.viewport(390, 760)
  harness.container.style.cssText = 'position:fixed;left:12px;bottom:16px;width:366px'
  await mount()
  const input = await type('hello ')
  const intro = page.getByTestId('composer-notification-intro')
  await until('explanation opens', () => intro.elements().length === 1)
  await userEvent.keyboard('@')
  const candidate = page.getByRole('option').first()
  await until('mention candidate opens', () => candidate.elements().length === 1)
  const option = candidate.element()
  const box = option.getBoundingClientRect()
  expect(option.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))).toBe(true)
  expect(intro.elements()).toHaveLength(0)
  await userEvent.keyboard('{Escape}')
  await until('the explanation returns when the picker closes', () => intro.elements().length === 1)
  expect(account.writes).toHaveLength(0)
  expect(document.activeElement).toBe(input.element())

  await userEvent.keyboard('{Backspace}@')
  await until('the first candidate reopens', () => candidate.elements().length === 1)
  expect(candidate.element().textContent).toContain('Agent 0')
  await candidate.click()
  await until('the selected member was inserted', () => input.element().querySelector('[data-mention-id="notification-agent-0"]') !== null)
})
it('keeps the explanation closed in another composer once it was closed any way', async () => {
  account.row = {}; ownSettings.set(['user'], account.row)
  await mount(); await type()
  await until('explanation opens', () => page.getByTestId('composer-notification-intro').elements().length === 1)
  await userEvent.keyboard('{Escape}')
  await until('explanation closed', () => page.getByTestId('composer-notification-intro').elements().length === 0)
  await until('stored on the account', () => account.row.composerNotificationIntro === 'seen')
  harness.cleanup(); harness = createReactHarness(); harness.container.style.cssText = 'position:absolute;left:24px;top:340px;width:894px'
  await mount(); await type()
  await until('the other composer shows its line', () => page.getByTestId('composer-notification').elements().length === 1)
  expect(page.getByTestId('composer-notification-intro').elements()).toHaveLength(0)
})
it('carries an earlier device "Got it" onto the account once, without showing the explanation again', async () => {
  account.row = {}; ownSettings.set(['user'], account.row)
  writeDevicePreferences({ composerListeningIntroSeen: true })
  await mount(); await type()
  await until('the line shows', () => page.getByTestId('composer-notification').elements().length === 1)
  await until('carried onto the account', () => account.row.composerNotificationIntro === 'seen')
  expect(page.getByTestId('composer-notification-intro').elements()).toHaveLength(0)
  expect(account.writes.length > 0 && account.writes.every(value => value === 'seen')).toBe(true)
})
it.each(['zh-CN', 'en-US'] as const)('lays the %s explanation diagram out from its own label lengths', async locale => {
  setLocalePreference(locale); account.row = {}; ownSettings.set(['user'], account.row)
  await mount(agents.map((agent, i) => i < 3 ? agent : { ...agent, listen_mode: 'passive' })); await type()
  await until('explanation opens', () => page.getByTestId('composer-notification-intro').elements().length === 1)
  const intro = page.getByTestId('composer-notification-intro').element()
  const box = (selector: string) => intro.querySelector(selector)!.getBoundingClientRect()
  const diagram = box('.composer-notification-diagram'), line = box('.composer-notification-diagram svg')
  const message = box('.composer-notification-diagram-message')
  const targets = [box('.composer-notification-diagram-active'), box('.composer-notification-diagram-other')]
  for (const part of [message, line, ...targets]) {
    expect(part.left).toBeGreaterThanOrEqual(diagram.left); expect(part.right).toBeLessThanOrEqual(diagram.right)
    expect(part.top).toBeGreaterThanOrEqual(diagram.top); expect(part.bottom).toBeLessThanOrEqual(diagram.bottom)
  }
  expect(message.right).toBeLessThanOrEqual(line.left)
  for (const target of targets) expect(line.right).toBeLessThanOrEqual(target.left)
  expect(targets[0].bottom).toBeLessThanOrEqual(targets[1].top)
  // The connector's path ends sit at 50% (message) and 25% / 75% (targets) of its own height.
  const centre = (rect: DOMRect) => rect.top + rect.height / 2
  expect(Math.abs(centre(message) - (line.top + line.height / 2))).toBeLessThanOrEqual(1)
  expect(Math.abs(centre(targets[0]) - (line.top + line.height / 4))).toBeLessThanOrEqual(1)
  expect(Math.abs(centre(targets[1]) - (line.top + line.height * 3 / 4))).toBeLessThanOrEqual(1)
})

it('previews inherited recipients and submits a self-reply without explicit mentions', async () => {
  await mount(agents, { messageId: 'my-message', senderName: 'Me', content: '@Agent 2',
    source: { sender_user_id: 'user-1', to_user_ids: [members[2].id], is_whisper: false } })
  await type('hello')
  await expect.element(page.getByText('只通知 Agent 2', { exact: true }).first()).toBeVisible()
  expect(audienceRpc).toHaveBeenCalledWith('preview_message_notifications', {
    p_chat_id: 'notification-room', p_reply_to_message_id: 'my-message', p_to_user_ids: null, p_annotations: null,
  })
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await until('reply sent', () => send.mock.calls.length === 1)
  expect(send.mock.calls[0][1]).toMatchObject({ replyToMessageId: 'my-message', toUserIds: [] })
})

it('keeps sending available when the backend has no preview RPC', async () => {
  await mount()
  const missing = { code: 'PGRST202', message: 'Missing preview RPC' }
  audienceRpc.mockResolvedValue({ data: null, error: missing })
  await type('hello')
  await until('missing RPC recorded', () => {
    const reading = notificationAudience.peek('notification-room', null, null, null)
    return reading.state !== 'unknown' && reading.error?.message === missing.message
  })
  expect(page.getByTestId('composer-notification').elements()).toHaveLength(0)
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await until('sent without a preview', () => send.mock.calls.length === 1)
  expect(send.mock.calls[0][1]).toMatchObject({ toUserIds: [] })
})

const fileId = 'c0123456-1234-4123-8123-c01234567890'
const beginDraft = async (chatId: string, quote?: ChatMessageComposerProps['quoteContent']) => {
  publishRendererSession('SIGNED_IN', { user: { id: 'user-1' }, access_token: 'fixture-only' } as Session)
  const draft = sessionAnnotations.forConversation({ kind: 'chat', chatId })
  draft.clear()
  await mount(agents, quote, { chatId, onSendAttachments: attach,
    groupMembers: [...members, { id: 'user-1', name: 'Me', type: 'human' }] })
  await expect.element(page.getByTestId('chat-composer')).toBeVisible()
  return draft
}
type Draft = Awaited<ReturnType<typeof beginDraft>>
const addFileComment = (draft: Draft) => draft.add({
  kind: 'file', file: { name: 'plan.md', target: groupFileLink(fileId, { at: { line: 5 } }) },
  places: [], text: 'Selected file text', annotation: 'Review this paragraph',
})
async function sampleImage() {
  const canvas = new OffscreenCanvas(65, 48)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#64748b'; ctx.fillRect(0, 0, 65, 48)
  return new File([await canvas.convertToBlob()], 'capture.png', { type: 'image/png' })
}
function addAttachment(file: File) {
  window.dispatchEvent(new CustomEvent(UI_EVENTS.composerAttachFiles, { detail: { files: [file] } }))
}
const replyQuote = { messageId: 'my-message', senderName: 'Me', content: '@Agent 2',
  source: { sender_user_id: 'user-1', to_user_ids: [members[2].id], is_whisper: false } }
const previewNode = () => harness.container.querySelector<HTMLElement>('[data-testid=composer-notification]')
const displayedRecipientNames = () => [...(previewNode()?.querySelectorAll('[data-order]') ?? [])]
  .map(el => el.getAttribute('aria-label')?.replace('只通知 ', ''))
const sendButton = () => page.getByRole('button', { name: '发送消息', exact: true })
const rpcRecipientIds = () => audienceRpc.mock.calls.filter(([name]) => name === 'preview_message_notifications')
  .at(-1)?.[1]?.p_to_user_ids as string[] | null | undefined
const draftCases: ReadonlyArray<{
  id: string; edit: (draft: Draft) => unknown; addressed?: boolean; attachment?: boolean; reply?: boolean; comment?: boolean
}> = [
  { id: 'plain text', edit: () => type('Review please') },
  { id: 'structural mention', addressed: true, edit: async () => {
    await type('Review please'); await page.getByRole('button', { name: '只通知 Agent 2', exact: true }).click()
  } },
  { id: 'opening agent call', addressed: true, edit: () => type('Agent 2: review please') },
  { id: 'reply', reply: true, edit: () => type('Review please') },
  { id: 'attachment only', attachment: true, edit: () => addAttachment(new File(['a'], 'plan.txt', { type: 'text/plain' })) },
  { id: 'image only', attachment: true, edit: async () => addAttachment(await sampleImage()) },
  { id: 'web comment only', attachment: true, comment: true, edit: async draft => draft.add({
    kind: 'browser', browserId: 'fixture', url: 'https://example.test', selector: null, targetPath: null,
    rect: { x: 0, y: 0, width: 32, height: 32 }, viewport: { width: 65, height: 48, scrollX: 0, scrollY: 0 },
    text: '', annotation: 'Check this button', screenshot: await sampleImage(),
  }) },
  // A comment, on a file or on someone's words, names no one: the send carries no names and the preview asks with no
  // list. Whom the server then picks for a comment on a folder file is input-area-default-recipients' case.
  { id: 'file comment only', comment: true, edit: addFileComment },
  { id: 'message comment only', comment: true, edit: draft => draft.add({
    kind: 'message', messageId: 'quoted-2', authorId: members[2].id, authorName: members[2].name, text: 'Earlier note', annotation: 'Review this',
  }) },
  { id: 'file comment plus text', comment: true, edit: async draft => { addFileComment(draft); await type('Review please') } },
]
it.each(draftCases)('address contract: $id', async entry => {
  const draft = await beginDraft('address-matrix-' + entry.id, entry.reply ? replyQuote : undefined)
  await entry.edit(draft)
  const expectedWire = entry.addressed ? [members[2].id] : []
  // No one named: the preview asks with no list (null) for files as for text, so it shows whoever the send will reach.
  const expectedPreview = entry.addressed ? expectedWire : null
  const expectedPeople = entry.addressed || entry.reply ? [members[2].name] : members.map(member => member.name).slice(0, 5)
  await until('composition preview uses final draft recipients', () =>
    !!previewNode() && JSON.stringify(displayedRecipientNames()) === JSON.stringify(expectedPeople))
  const visibleRecipientNames = displayedRecipientNames()
  const previewIds = rpcRecipientIds()
  expect(previewIds).toEqual(expectedPreview)
  await sendButton().click()
  await until('composer dispatch entered actual submit route', () => send.mock.calls.length + attach.mock.calls.length === 1)
  const call = entry.attachment ? attach.mock.calls[0] : send.mock.calls[0]
  expect(call?.[1]?.toUserIds).toEqual(expectedWire)
  expect(previewIds ?? []).toEqual(call?.[1]?.toUserIds)
  if (entry.reply) expect(call?.[1]?.replyToMessageId).toBe(replyQuote.messageId)
  if (entry.comment) expect(call?.[1]?.annotations).toHaveLength(1)
  if (entry.addressed) expect(visibleRecipientNames).toEqual(call?.[1]?.toUserIds?.map(id => members.find(member => member.id === id)?.name))
})
it('submits file comments through the main Send action in the phone shell', async () => {
  await page.viewport(390, 844)
  document.documentElement.setAttribute('data-phone-shell', '')
  harness.container.style.cssText = 'position:fixed;left:8px;bottom:18px;width:374px'
  const draft = await beginDraft('address-phone-comment')
  addFileComment(draft)
  await expect.element(sendButton()).toBeEnabled()
  await sendButton().click()
  await until('phone main action sent', () => send.mock.calls.length === 1)
  expect(send.mock.calls[0][1]).toMatchObject({ toUserIds: [], annotations: [expect.anything()] })
})

const evidence = import.meta.env.VITE_COMPOSER_ADDRESS_CAPTURE
if (evidence) for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ['light', 'dark'] as const) {
  for (const subject of ['attachment', 'file-comment'] as const) {
    it(`capture address ${subject} ${width} ${theme}`, async () => {
      await page.viewport(width, height)
      writeThemePreference(theme)
      if (width < 720) document.documentElement.setAttribute('data-phone-shell', '')
      harness.container.style.cssText = `position:fixed;left:${width < 720 ? 8 : 220}px;bottom:${width < 720 ? 18 : 220}px;width:${width < 720 ? 374 : 1000}px`
      const draft = await beginDraft(`capture-${width}-${theme}-${subject}`)
      if (subject === 'file-comment') {
        addFileComment(draft)
        await until('annotation tray is mounted', () => !!harness.container.querySelector('[data-composer-annotations]'))
      } else {
        addAttachment(new File(['fixture'], 'plan.txt', { type: 'text/plain' }))
        await until('attachment chip is staged', () => !!harness.container.querySelector('[data-slot=composer-attachment]'))
      }
      if (evidence === 'after') await expect.element(page.getByTestId('composer-notification')).toBeVisible()
      await page.screenshot({ path: `../../../../../../../test-results/composer-address-241/${evidence}-${subject}-${width}-${theme}.png`, animations: 'disabled' })
    })
  }
}

it('removes whitespace when sending an attachment without a caption', async () => {
  await beginDraft('attachment-spaces')
  const input = await type('   ')
  expect(input.element().textContent).toHaveLength(3)
  addAttachment(new File(['a'], 'plan.txt', { type: 'text/plain' }))
  await sendButton().click()
  await until('file sent', () => attach.mock.calls.length === 1)
  expect(attach.mock.calls[0][1]?.caption).toBeUndefined()
  expect(input.element().textContent).toBe('')
})
