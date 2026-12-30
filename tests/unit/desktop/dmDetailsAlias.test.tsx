// @vitest-environment jsdom
//
// A friend chat's details carry my name for that person, as a group's details carry my name for the group: people looked
// for it there and found only faces.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chat, createNode, createReactHarness, displayIdentity, renderWithAppProviders, typeInto } from '../../support/testHarness'

const shell = vi.hoisted(() => ({ mobile: false }))
vi.mock('../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: () => shell.mobile, readMobileShell: () => shell.mobile }))
// Who may be named is useAliasTarget's to say (friend or colleague, alias list read): here it names the one friend.
vi.mock('../../../apps/desktop/src/hooks/useDirectoryAliases', async (original) => ({
  ...(await original<object>()),
  useAliasTarget: (id: string | null) => id === 'friend-1' ? { id: 'friend-1', alias: null } : undefined,
}))

const { ChatSettingsPanel } = await import('../../../apps/desktop/src/components/chat/ChatSettingsPanel')

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup(); shell.mobile = false })

async function renderDm(peer: string, updateContactAlias: (id: string, alias: string) => Promise<void>) {
  const activeChat = chat({ id: 'dm-1', kind: 'dm', name: '', peer_user_id: peer })
  await renderWithAppProviders(harness, createNode(ChatSettingsPanel, {
    activeChat, mobile: shell.mobile, messages: [], onClose: vi.fn(), currentUserId: 'me', memberProfiles: [],
    onSetNotificationLevel: vi.fn(), onTogglePinned: vi.fn(), groupCollabSnapshot: null,
    groupAgentStatuses: {}, onReloadGroupCollab: vi.fn(), onLeaveGroup: vi.fn(), onDissolveGroup: vi.fn(),
  }), { auth: { id: 'me' }, contacts: { contacts: [], updateContactAlias }, chat: { chats: [activeChat], identitiesById: {
    'friend-1': displayIdentity('friend-1', { display_name: '好友甲' }),
    'stranger-1': displayIdentity('stranger-1', { display_name: '路人乙' }),
    'agent-1': displayIdentity('agent-1', { type: 'agent', display_name: '别人的智能体', owner_user_id: 'friend-1' }),
  } } })
}

describe('private alias on a friend chat\'s details', () => {
  it.each([false, true])('saves my name for the friend from the details (mobile=%s)', async (mobile) => {
    shell.mobile = mobile
    const save = vi.fn(async () => {})
    await renderDm('friend-1', save)
    const input = harness.container.querySelector<HTMLInputElement>('[data-testid="dm-alias-input"]')!
    input.focus()
    await typeInto(input, '老甲')
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(save).toHaveBeenCalledExactlyOnceWith('friend-1', '老甲')
  })

  it.each(['stranger-1', 'agent-1'])('offers no alias for %s', async (peer) => {
    await renderDm(peer, vi.fn(async () => {}))
    expect(harness.container.textContent).toContain('聊天')
    expect(harness.container.querySelector('[data-testid="dm-alias-row"]')).toBeNull()
  })
})
