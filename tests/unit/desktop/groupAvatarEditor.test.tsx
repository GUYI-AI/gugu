// @vitest-environment jsdom
//
// The group avatar editor: one's own Agents seated in the group can be asked for a picture, and the request is the
// person's own message to the chat. Nothing is offered that cannot work: no Agent row without such an Agent, no
// "Restore default" on the default face.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNode, createReactHarness, renderWithAppProviders, waitForCondition } from '../../support/testHarness'

const send = vi.hoisted(() => vi.fn(async (_chatId: string, _text: string, _opts: unknown): Promise<string | undefined> => 'message-1'))
const seats = vi.hoisted(() => ({
  ids: [] as string[], status: {} as Record<string, string>,
  messages: [] as { chat_id: string; sender_user_id: string; created_at: string; to_user_ids?: string[] }[],
}))
vi.mock('@/store/chatContext', async (original) => ({ ...await original<object>(), useChatStore: () => ({ sendMessageToChat: send, messages: seats.messages }) }))
vi.mock('@/hooks/useAgentDisplayStatus', async (original) => ({ ...await original<object>(), useAgentDisplayStatuses: () => seats.status }))
vi.mock('@/lib/rosterChanges', async (original) => ({ ...await original<object>(), useRosters: () => ({ 'chat-1': seats.ids }) }))
vi.mock('@/hooks/useOwnedAgents', () => ({ useOwnedAgents: () => [{ id: 'mine', display_name: 'Ayaka', avatar: null }, { id: 'other', display_name: 'Keqing', avatar: null }] }))

const { GroupAvatarControl } = await import('../../../apps/desktop/src/components/chat/GroupAvatarEditor')

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); seats.ids = ['mine']; seats.status = {}; seats.messages = [] })
afterEach(() => { harness.cleanup(); vi.clearAllMocks() })

const one = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
async function press(element: HTMLElement | null) {
  expect(element).not.toBeNull()
  await act(async () => { element!.click() })
}
async function open(avatarUrl: string | null = null) {
  await renderWithAppProviders(harness, createNode(GroupAvatarControl, {
    chatId: 'chat-1', name: 'Team', settings: { can_manage: true, avatar_url: avatarUrl }, size: 64,
    setAvatarUrl: () => {}, onError: () => {},
  } as never), { contacts: {} })
  await press(one('group-avatar'))
}

describe('group avatar editor', () => {
  it('offers no reset on the default face', async () => {
    await open()
    expect(one('group-avatar-upload')).not.toBeNull()
    expect(one('group-avatar-reset')).toBeNull()
  })

  it('offers reset once the group has its own picture', async () => {
    await open('https://files.invalid/face.png')
    expect(one('group-avatar-reset')).not.toBeNull()
  })

  it('offers no Agent row when none of one’s Agents is seated in the group', async () => {
    seats.ids = ['someone-else']
    await open()
    expect(one('group-avatar-draw')).toBeNull()
  })

  const drawer = () => one('group-avatar-draw')?.textContent
  const pick = (id: string) => document.querySelector<HTMLElement>(`[data-pick-row="${id}"]`)
  const spoke = (id: string, minutesAgo = 1) => ({ chat_id: 'chat-1', sender_user_id: id, created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() })

  it('asks the named Agent in one press and closes', async () => {
    await open()
    expect(one('group-avatar-other-agent')).toBeNull()
    await press(one('group-avatar-draw'))
    await waitForCondition(() => one('group-avatar-editor') === null, 'editor stays open')
    expect(send).toHaveBeenCalledWith('chat-1', expect.stringContaining('@Ayaka'), { toUserIds: ['mine'] })
  })

  it('names the Agent that spoke here latest, whoever was addressed since', async () => {
    seats.ids = ['mine', 'other']
    seats.messages = [spoke('mine', 10), spoke('other', 5), { ...spoke('me', 1), to_user_ids: ['mine'] }]
    await open()
    expect(drawer()).toContain('Keqing')
  })

  it('names another one while that Agent is offline', async () => {
    seats.ids = ['mine', 'other']
    seats.messages = [spoke('other')]
    seats.status = { other: 'offline' }
    await open()
    expect(drawer()).toContain('Ayaka')
  })

  it('offers the others in the same order, and asks only the one picked', async () => {
    seats.ids = ['mine', 'other']
    seats.messages = [spoke('other')]
    await open()
    await press(one('group-avatar-other-agent'))
    expect([...document.querySelectorAll<HTMLElement>('[data-pick-row]')].map((row) => row.dataset.pickRow)).toEqual(['other', 'mine'])
    expect(send).not.toHaveBeenCalled()
    await press(pick('mine'))
    await waitForCondition(() => one('group-avatar-agents') === null, 'picker stays open')
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('chat-1', expect.stringContaining('@Ayaka'), { toUserIds: ['mine'] })
  })

  it.each([
    ['is not sent', () => send.mockResolvedValueOnce(undefined)],
    ['cannot be kept', () => send.mockRejectedValueOnce(new Error('storage full'))],
  ])('stays open, says so and takes another press when the message %s', async (_, fail) => {
    fail()
    await open()
    await press(one('group-avatar-draw'))
    await waitForCondition(() => document.querySelector('[role="alert"]') !== null, 'no error shown')
    await press(one('group-avatar-draw'))
    await waitForCondition(() => one('group-avatar-editor') === null, 'second press ignored')
  })

  it.each([
    ['is not sent', () => send.mockResolvedValueOnce(undefined)],
    ['cannot be kept', () => send.mockRejectedValueOnce(new Error('storage full'))],
  ])('keeps the list open and takes another pick when the message %s', async (_, fail) => {
    seats.ids = ['mine', 'other']
    fail()
    await open()
    await press(one('group-avatar-other-agent'))
    await press(pick('other'))
    await waitForCondition(() => document.querySelector('[role="alert"]') !== null, 'no error shown')
    expect(one('group-avatar-agents')).not.toBeNull()
    await press(pick('other'))
    await waitForCondition(() => one('group-avatar-agents') === null, 'second pick ignored')
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('has one request in flight across both pages, and lets another Agent be picked after it fails', async () => {
    seats.ids = ['mine', 'other']
    seats.messages = [spoke('mine')]
    let settle!: (id: string | undefined) => void
    send.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve }))
    await open()
    await press(one('group-avatar-other-agent'))
    await press(pick('other'))
    await press([...one('group-avatar-agents')!.querySelectorAll<HTMLElement>('button[aria-label]')].find((button) => /close|关闭/i.test(button.ariaLabel ?? button.getAttribute('aria-label')!)) ?? null)
    await waitForCondition(() => one('group-avatar-draw') !== null, 'not back on the editor')
    await press(one('group-avatar-draw'))
    expect(send).toHaveBeenCalledTimes(1)
    await act(async () => settle(undefined))
    await press(one('group-avatar-other-agent'))
    await press(pick('mine'))
    await waitForCondition(() => one('group-avatar-editor') === null && one('group-avatar-agents') === null, 'retry ignored')
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith('chat-1', expect.stringContaining('@Ayaka'), { toUserIds: ['mine'] })
  })
})
