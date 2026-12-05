// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'

const mocks = vi.hoisted(() => ({
  markRead: vi.fn(),
  archive: vi.fn(async () => true),
  removeOwnedAgent: vi.fn(),
  updateAgentProfile: vi.fn(),
  showModal: vi.fn(),
  toast: vi.fn(),
  chats: [] as ChatItem[],
  identities: {} as Record<string, { type: string; id: string; owner_user_id?: string; display_name: string; removed_at?: string }>,
  retiredAssistantId: null as string | null,
}))

vi.mock('@/store/chatContext', () => ({
  useChatStore: () => ({
    chats: mocks.chats, identitiesById: mocks.identities,
  }),
}))
vi.mock('@/store/contactsContext', () => ({
  useContactsStore: () => ({ removeOwnedAgent: mocks.removeOwnedAgent, updateAgentProfile: mocks.updateAgentProfile }),
}))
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
  Menu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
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
let container: HTMLDivElement
const onHide = vi.fn<() => void>()
const close = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.chats = []
  mocks.identities = {}
  mocks.retiredAssistantId = null
  // The owned agent entry's rule, as the shell installs it: an agent of mine that is not the retired assistant.
  uninstall = installOwnedAgentEntry({ open: () => false, owns: (id) => id !== mocks.retiredAssistantId && mocks.identities[id]?.owner_user_id === 'owner' })
  onHide.mockReset()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  uninstall()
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
  await render(row)
  expect(button('delete-chat')).toBeNull()
  await act(async () => button('rename-agent')!.click())
  expect(mocks.showModal).toHaveBeenCalledWith('renameSessionModal', expect.objectContaining({ currentTitle: 'Fixture Agent' }))
  await act(async () => button('archive')!.click())
  expect(mocks.archive).toHaveBeenCalledExactlyOnceWith('agent', 'Fixture Agent', mocks.removeOwnedAgent)
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith('toast.deletedAgent', 'success')
})

// gugu-dev#2277: the menu archives and edits an agent the owned agent entry calls mine (not the retired assistant, whose
// DM is an archive) and that is not deleted.
it('offers no rename or archive for the retired assistant', async () => {
  const row = chat({ kind: 'dm', peer_user_id: 'assistant' })
  mocks.identities.assistant = { type: 'agent', id: 'assistant', owner_user_id: 'owner', display_name: 'Fixture Assistant' }
  mocks.retiredAssistantId = 'assistant'
  await render(row)
  expect(button('rename-agent')).toBeNull()
  expect(button('archive')).toBeNull()
})

it('offers no rename or archive for a deleted agent', async () => {
  const row = chat({ kind: 'dm', peer_user_id: 'agent' })
  mocks.identities.agent = { type: 'agent', id: 'agent', owner_user_id: 'owner', display_name: 'Fixture Agent', removed_at: '2026-12-01' }
  await render(row)
  expect(button('rename-agent')).toBeNull()
  expect(button('archive')).toBeNull()
})
