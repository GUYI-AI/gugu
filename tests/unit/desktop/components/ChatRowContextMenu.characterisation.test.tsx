// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'

const mocks = vi.hoisted(() => ({
  markRead: vi.fn(),
  archive: vi.fn<() => Promise<'toast.archivedAgentIdentity' | 'toast.deletedAgent' | null>>(),
  removeOwnedAgent: vi.fn(),
  updateAgentProfile: vi.fn(),
  showModal: vi.fn(),
  toast: vi.fn(),
  chats: [] as ChatItem[],
  identities: {} as Record<string, { type: string; id: string; owner_user_id?: string; display_name: string }>,
  /** What the store holds of an agent's profile; one it does not hold is asked for (`asked`). */
  profiles: {} as Record<string, { session_archived_at?: string }>,
  asked: [] as string[],
  friend: undefined as { id: string; display_name: string; avatar: null; alias: string | null } | undefined,
}))

vi.mock('@/store/chatContext', () => ({
  useChatStore: () => ({
    chats: mocks.chats, identitiesById: mocks.identities, profilesById: mocks.profiles,
  }),
}))
vi.mock('@/hooks/useContact', () => ({
  useContact: (id: string | null) => mocks.friend?.id === id ? mocks.friend : undefined,
  useMyAgent: (id: string | undefined) => {
    const profile = id ? mocks.profiles[id] : undefined
    if (id && !profile) mocks.asked.push(id)
    return { agent: profile && !profile.session_archived_at ? { id } : undefined }
  },
}))
vi.mock('@/components/contacts/AliasSheet', () => ({
  AliasSheet: ({ name, alias }: { name: string; alias: string | null }) => <div data-testid="alias-sheet">{name}|{alias}</div>,
}))
vi.mock('@/store/contactsContext', () => ({
  useContactsStore: () => ({ removeOwnedAgent: mocks.removeOwnedAgent, updateAgentProfile: mocks.updateAgentProfile }),
}))
vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: { id: 'owner' } }) }))
vi.mock('@/components/toastContext', () => ({ useToast: () => ({ toast: mocks.toast }) }))
vi.mock('@/hooks/useMarkChatsRead', () => ({ useMarkChatsRead: () => mocks.markRead }))
vi.mock('@/session/renderer/lib/remote-sessions/session-directory', () => ({
  directoryRows: () => [], useDirectoryDevices: () => [], useLiveDeviceSessions: () => [],
}))
vi.mock('@/lib/archiveOwnedAgent', () => ({ confirmOwnedAgentArchive: mocks.archive }))
vi.mock('@renderer/lib/modal/modal-provider', () => ({ showModal: mocks.showModal }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/components/ui/Menu', () => ({
  Menu: ({ children, onClose }: { children: ReactNode; onClose: () => void }) => <div><button data-testid="menu-dismiss" onClick={onClose} />{children}</div>,
  MenuFold: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  MenuItem: ({ children, disabled, onClick, 'data-testid': testId }: {
    children: ReactNode; disabled?: boolean; onClick: () => void; 'data-testid': string
  }) => <button disabled={disabled} onClick={onClick} data-testid={testId}>{children}</button>,
  MenuSeparator: () => <hr />,
}))

const { ChatRowContextMenu } = await import('@/components/chat/ChatRowContextMenu')
const { installOwnedAgentEntry } = await import('@/lib/agents/ownedAgentConversation')

function chat(overrides: Partial<ChatItem> = {}): ChatItem {
  return {
    id: 'chat', kind: 'group', status: 'active', name: 'Fixture Group', created_at: '2026-01-01',
    last_message_at: null, last_message_preview: null, first_unread: null, first_call: null, calls: 0, pinned_message_id: null,
    last_read_seq: 0, next_message_seq: 1, ...overrides,
  }
}

let root: Root
let uninstall: () => void = () => {}
let retiredAssistantId: string | null = null
let container: HTMLDivElement
const onHide = vi.fn<() => void>()
const close = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  mocks.archive.mockReset().mockResolvedValue('toast.archivedAgentIdentity')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.chats = []
  mocks.identities = {}
  mocks.profiles = {}
  mocks.asked = []
  retiredAssistantId = null
  // The owned agent entry, as the shell installs it: an agent of mine that is not the retired assistant.
  uninstall = installOwnedAgentEntry({ open: () => false, owns: (id) => id !== retiredAssistantId && mocks.identities[id]?.owner_user_id === 'owner' })
  onHide.mockReset()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  uninstall()
  mocks.friend = undefined
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function render(row: ChatItem) {
  return act(async () => root.render(<ChatRowContextMenu chat={row} x={0} y={0} onClose={close}
    onPin={vi.fn()} onSetNotificationLevel={vi.fn()} onHide={onHide} />))
}

function button(action: string) {
  return container.querySelector<HTMLButtonElement>(`[data-testid="conversation-row-${action}"]`)
}

it('offers mark read for an unread descendant of the selected conversation', async () => {
  const row = chat()
  mocks.chats = [row, chat({ id: 'child', kind: 'topic', source_chat_id: row.id, first_unread: { message_id: 'message', seq: 1 } })]
  await render(row)
  expect(button('mark-read')?.disabled).toBe(false)
  await act(async () => button('mark-read')!.click())
  expect(close).toHaveBeenCalledOnce()
  expect(mocks.markRead).toHaveBeenCalledExactlyOnceWith(row.id)
})

it('hides the row on this device without archiving, and offers no delete', async () => {
  const row = chat()
  await render(row)
  expect(button('delete-chat')).toBeNull()
  await act(async () => button('hide-chat')!.click())
  expect(onHide).toHaveBeenCalledOnce()
  expect(mocks.archive).not.toHaveBeenCalled()
})

it('offers rename and confirmed archive for its owned agent', async () => {
  const row = chat({ kind: 'dm', peer_user_id: 'agent' })
  mocks.identities.agent = { type: 'agent', id: 'agent', owner_user_id: 'owner', display_name: 'Fixture Agent' }
  mocks.profiles.agent = {}
  await render(row)
  expect(button('delete-chat')).toBeNull()
  await act(async () => button('rename-agent')!.click())
  expect(mocks.showModal).toHaveBeenCalledWith('renameSessionModal', expect.objectContaining({ currentTitle: 'Fixture Agent' }))
  await act(async () => button('archive')!.click())
  expect(mocks.archive).toHaveBeenCalledExactlyOnceWith('agent', 'Fixture Agent', mocks.removeOwnedAgent)
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith('toast.archivedAgentIdentity', 'success')
})

it.each(['toast.deletedAgent', null] as const)('forwards the retained-identity result, or stays quiet on cancellation (%s)', async (result) => {
  mocks.archive.mockResolvedValueOnce(result)
  mocks.identities.agent = { type: 'agent', id: 'agent', owner_user_id: 'owner', display_name: 'Fixture Agent' }
  mocks.profiles.agent = {}
  await render(chat({ kind: 'dm', peer_user_id: 'agent' }))
  await act(async () => button('archive')!.click())
  expect(mocks.toast.mock.calls).toEqual(result ? [[result, 'success']] : [])
})

it('asks for the profile the list did not bring, with archive in its place and disabled until it is read', async () => {
  const row = chat({ kind: 'dm', peer_user_id: 'agent' })
  const actions = () => [...container.querySelectorAll('[data-testid^="conversation-row-"]')].map((item) => item.getAttribute('data-testid'))
  mocks.identities.agent = { type: 'agent', id: 'agent', owner_user_id: 'owner', display_name: 'Fixture Agent' }
  await render(row)
  expect(mocks.asked).toContain('agent')
  expect(button('archive')?.disabled).toBe(true)
  const unread = actions()
  mocks.profiles.agent = {}
  await render(chat({ kind: 'dm', peer_user_id: 'agent' }))
  expect(button('archive')?.disabled).toBe(false)
  expect(actions()).toEqual(unread)
  mocks.profiles.agent = { session_archived_at: '2026-01-01' }
  await render(chat({ kind: 'dm', peer_user_id: 'agent' }))
  expect(button('archive')).toBeNull()
})

// gugu-dev#2318: the retired assistant's chat stays an archive to open and read; only renaming and archiving the agent go.
it('offers no rename or archive for the retired assistant, and keeps the rest of the menu', async () => {
  const row = chat({ kind: 'dm', peer_user_id: 'assistant' })
  mocks.identities.assistant = { type: 'agent', id: 'assistant', owner_user_id: 'owner', display_name: 'Fixture Assistant' }
  retiredAssistantId = 'assistant'
  await render(row)
  expect(button('rename-agent')).toBeNull()
  expect(button('archive')).toBeNull()
  expect(button('pin')).not.toBeNull()
  expect(button('hide-chat')).not.toBeNull()
})

it('offers 设置备注 on a friend\'s DM row, and opens the alias sheet without closing its host', async () => {
  mocks.identities.person = { type: 'human', id: 'person', display_name: 'Alice' }
  await render(chat({ kind: 'dm', peer_user_id: 'person' }))
  expect(button('set-alias')).toBeNull()
  mocks.friend = { id: 'person', display_name: 'Alice', avatar: null, alias: 'Pilot' }
  await render(chat({ kind: 'dm', peer_user_id: 'person' }))
  await act(async () => button('set-alias')!.click())
  expect(container.querySelector('[data-testid="alias-sheet"]')?.textContent).toBe('Alice|Pilot')
  expect(close).not.toHaveBeenCalled()
})

it('can still be dismissed when the person stops being my friend while the alias sheet is open', async () => {
  mocks.identities.person = { type: 'human', id: 'person', display_name: 'Alice' }
  mocks.friend = { id: 'person', display_name: 'Alice', avatar: null, alias: null }
  await render(chat({ kind: 'dm', peer_user_id: 'person' }))
  await act(async () => button('set-alias')!.click())
  mocks.friend = undefined
  await render(chat({ kind: 'dm', peer_user_id: 'person' }))
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="menu-dismiss"]')!.click())
  expect(close).toHaveBeenCalledTimes(1)
})
