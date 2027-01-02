// @vitest-environment jsdom
//
// The group avatar editor: one's own Agents seated in the group can be asked for a picture, and the request is the
// person's own message to the chat. Nothing is offered that cannot work: no Agent row without such an Agent, no
// "Restore default" on the default face.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNode, createReactHarness, renderWithAppProviders, waitForCondition } from '../../support/testHarness'

const send = vi.hoisted(() => vi.fn(async (_chatId: string, _text: string, _opts: unknown): Promise<string | undefined> => 'message-1'))
const seats = vi.hoisted(() => ({ ids: [] as string[] }))
vi.mock('@/store/chatContext', async (original) => ({ ...await original<object>(), useChatStore: () => ({ sendMessageToChat: send }) }))
vi.mock('@/lib/rosterChanges', async (original) => ({ ...await original<object>(), useRosters: () => ({ 'chat-1': seats.ids }) }))
vi.mock('@/hooks/useOwnedAgents', () => ({ useOwnedAgents: () => [{ id: 'mine', display_name: 'Ayaka', avatar: null }] }))

const { GroupAvatarControl } = await import('../../../apps/desktop/src/components/chat/GroupAvatarEditor')

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); seats.ids = ['mine'] })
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

  it('asks the picked Agent in the chat and closes', async () => {
    await open()
    await press(one('group-avatar-draw'))
    await press(document.querySelector<HTMLElement>('[data-pick-row="mine"]'))
    await waitForCondition(() => one('group-avatar-agents') === null, 'picker stays open')
    expect(send).toHaveBeenCalledWith('chat-1', expect.stringContaining('@Ayaka'), { toUserIds: ['mine'] })
    expect(one('group-avatar-upload')).toBeNull()
  })

  it.each([
    ['is not sent', () => send.mockResolvedValueOnce(undefined)],
    ['cannot be kept', () => send.mockRejectedValueOnce(new Error('storage full'))],
  ])('stays on the picker, says so and takes another press when the message %s', async (_, fail) => {
    fail()
    await open()
    await press(one('group-avatar-draw'))
    await press(document.querySelector<HTMLElement>('[data-pick-row="mine"]'))
    await waitForCondition(() => document.querySelector('[role="alert"]') !== null, 'no error shown')
    await press(document.querySelector<HTMLElement>('[data-pick-row="mine"]'))
    await waitForCondition(() => one('group-avatar-agents') === null, 'second press ignored')
  })
})
