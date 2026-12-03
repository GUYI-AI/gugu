// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { PersonalConversationHiding } from '@/lib/hideListedConversation'
import type { showConversationHideNotice } from '@/lib/conversationHideNotice'

const mocks = vi.hoisted(() => ({
  markRead: vi.fn(),
  clearConversation: vi.fn(),
  undoHide: vi.fn(),
  notice: vi.fn<typeof showConversationHideNotice>(),
  archive: vi.fn(async () => true),
  removeOwnedAgent: vi.fn(),
  updateAgentProfile: vi.fn(),
  showModal: vi.fn(),
  toast: vi.fn(),
  boundary: new AbortController().signal,
  chats: [] as ChatItem[],
  identities: {} as Record<string, { type: string; id: string; owner_user_id?: string; display_name: string }>,
}))

vi.mock('@/store/chatContext', () => ({
  useChatStore: () => ({
    chats: mocks.chats, identitiesById: mocks.identities,
    clearConversation: mocks.clearConversation, undoConversationHide: mocks.undoHide,
  }),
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
vi.mock('@/lib/authSessionLoss', () => ({ currentAuthSessionSignal: () => mocks.boundary }))
vi.mock('@/lib/conversationHideNotice', () => ({ showConversationHideNotice: mocks.notice }))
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

function chat(overrides: Partial<ChatItem> = {}): ChatItem {
  return {
    id: 'chat', kind: 'group', status: 'active', name: 'Fixture Group', created_at: '2026-01-01',
    last_message_at: null, last_message_preview: null, first_unread: null, first_call: null, calls: 0, pinned_message_id: null,
    last_read_seq: 0, next_message_seq: 1, ...overrides,
  }
}

let root: Root
let container: HTMLDivElement
const onHide = vi.fn<() => Promise<PersonalConversationHiding | undefined>>()
const close = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.chats = []
  mocks.identities = {}
  onHide.mockReset()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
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

it('keeps personal hiding separate from clearing or archiving and retains its scoped undo receipt', async () => {
  const row = chat()
  const receipt: PersonalConversationHiding = {
    chat_id: row.id, hidden_at: '2026-01-01T00:00:00Z', operation_id: 'operation', account_revision: '1',
  }
  onHide.mockResolvedValue(receipt)
  await render(row)
  await act(async () => button('hide-chat')!.click())
  expect(onHide).toHaveBeenCalledOnce()
  expect(mocks.clearConversation).not.toHaveBeenCalled()
  expect(mocks.archive).not.toHaveBeenCalled()
  const notice = mocks.notice.mock.calls[0]?.[0]
  expect(notice).toMatchObject({ accountId: 'owner', name: row.name, receipt, boundary: mocks.boundary })
  await notice?.undo()
  expect(mocks.undoHide).toHaveBeenCalledExactlyOnceWith(row.id, receipt.operation_id)
})

it('offers rename and confirmed archive for its owned agent without offering conversation clearing', async () => {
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
