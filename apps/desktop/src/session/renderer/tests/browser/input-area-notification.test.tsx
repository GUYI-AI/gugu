import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { notificationAudience } from '@/components/chat/notificationAudience'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { readDevicePreferences, writeDevicePreferences } from '@/lib/devicePreferences'
import { followRendererSession } from '@/lib/replica'
import { ownSettings } from '@/lib/ownSettings'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import type { GroupAgentItem } from '@gugu/core/shared/types/chat'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

const members = Array.from({ length: 7 }, (_, i) => ({ id: `notification-agent-${i}`, name: `Agent ${i}`, type: 'agent' as const }))
const agents: GroupAgentItem[] = members.map(member => ({ id: member.id, type: 'agent', role: 'member', account_status: 'active',
  listen_mode: 'active', client: null, model_source: null, tools: [], permission_scope: null,
  current_task_id: null, current_task_title: null, last_action: null, last_active_at: null }))
let harness: ReturnType<typeof createReactHarness>
let preferences: ReturnType<typeof readDevicePreferences>
const send = vi.fn(async (_text: string, _options?: { toUserIds?: string[] | null }) => {})
// The explanation's "seen" is a key of the account's own `user` settings row (lib/composerNotificationIntro), which the
// replica holds for the signed-in account: sign `user-1` in before the replica module loads.
const account = vi.hoisted(() => (localStorage.setItem('gugu.readModel.v1.account', 'user-1'), { row: {} as Record<string, unknown>, writes: [] as unknown[] }))
vi.mock('@gugu/core/cloud/userSettings', async (original) => ({ ...await original<object>(),
  readUserSettingsConfig: async () => account.row,
  updateUserSettingsKey: async (_client: unknown, userId: string, scope: string, key: string, edit: (value: unknown) => unknown) => {
    account.row = { ...account.row, [key]: edit(account.row[key]) }; account.writes.push(account.row[key])
    return { user_id: userId, scope, config: account.row, version: account.writes.length }
  } }))

// Presentation fixture: the backend contract tests compare these IDs with recorded calls and wakes.
const audienceRpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', async original => ({
  ...await original<typeof import('@/lib/supabase')>(),
  chatDb: { rpc: audienceRpc },
}))

async function mount(roster: GroupAgentItem[] | null = agents, quote?: React.ComponentProps<typeof ChatMessageComposer>['quoteContent']) {
  const active = roster?.filter(agent => agent.listen_mode === 'active').map(agent => agent.id) ?? []
  audienceRpc.mockImplementation(async (name: string, args: { p_to_user_ids: string[] | null; p_reply_to_message_id: string | null }) => {
    if (name !== 'preview_message_notifications') throw new Error('Unexpected RPC: ' + name)
    const addressed = args.p_to_user_ids ?? (args.p_reply_to_message_id ? [members[2].id] : null)
    return { data: { directed: !!addressed, everyone: false, everyoneAccepted: false,
      activeIds: active, agentIds: members.map(member => member.id), rawActiveCount: active.length,
      blockedCount: 0, recipientIds: addressed ?? active }, error: null }
  })
  await renderWithAppProviders(harness, <LocalizationProvider><ChatMessageComposer chatId="notification-room" currentUserId="user-1"
    isGroupChat groupMembers={members} groupAgents={roster} quoteContent={quote} onSend={send} /></LocalizationProvider>)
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
  send.mockClear()
})
afterEach(() => { harness.cleanup(); writeDevicePreferences(preferences) })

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
  await expect.element(page.getByText('不通知智能体，@ 谁通知谁', { exact: true })).toBeVisible()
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
    p_chat_id: 'notification-room', p_reply_to_message_id: 'my-message', p_to_user_ids: null,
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
    const reading = notificationAudience.peek('notification-room', null, null)
    return reading.state !== 'unknown' && reading.error?.message === missing.message
  })
  expect(page.getByTestId('composer-notification').elements()).toHaveLength(0)
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await until('sent without a preview', () => send.mock.calls.length === 1)
  expect(send.mock.calls[0][1]).toMatchObject({ toUserIds: [] })
})
