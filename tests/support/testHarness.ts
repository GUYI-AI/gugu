import { act, createElement, type ElementType, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi } from 'vitest'
import type { Editor } from '../../packages/session-ui/node_modules/@tiptap/core'
import type { ChatItem, Device, MessageItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { hasProfile, type ContactUser, type ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { ToastContext, type ToastContextValue } from '../../apps/desktop/src/components/toastContext'
import { AuthContext, type AuthUser } from '../../apps/desktop/src/store/auth'
import { followRendererSession, queryClient } from '../../apps/desktop/src/lib/replica'
import { ChatStoreProvider, useDraftAttachmentsStore, useDraftStore } from '../../apps/desktop/src/store/chatContext'
import { createShellTabStore, ShellTabContext } from '../../apps/desktop/src/lib/shellTab'
import type { SidebarTab } from '../../packages/core/src/shared/enums/sidebarTabModels'
import type { ChatContextValue } from '../../apps/desktop/src/store/chatContext'
import { chatWindowStub } from './chatWindowStub'
import { ContactsContext } from '../../apps/desktop/src/store/contactsContext'
import type { ContactsContextValue } from '../../apps/desktop/src/store/contactsContext'
import type { DisplayIdentity } from '../../apps/desktop/src/lib/displayIdentity'
import { notifyManager } from '@tanstack/react-query'

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// Replicas deliver their readings in the same tick (react-query's default is a timer): a case that awaits its mocks sees them.
notifyManager.setScheduler((callback) => { callback() })

export function createReactHarness() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root: Root = createRoot(container)

  return {
    container,
    async render(node: ReactNode) {
      await act(async () => {
        root.render(node)
      })
    },
    /** `keepReads`: unmount only, the app keeps running (a case about what the cache keeps for a later mount). */
    cleanup({ keepReads = false }: { keepReads?: boolean } = {}) {
      // TipTap defers destruction to the next tick. Finish owned editor teardown
      // while jsdom still exists, before Vitest removes its window global.
      const editors = new Set(Array.from(
        container.querySelectorAll<HTMLElement & { editor?: Editor }>('[contenteditable]'),
        (element) => element.editor,
      ).filter((editor): editor is Editor => typeof editor?.destroy === 'function'))
      act(() => {
        root.unmount()
        for (const editor of editors) {
          if (!editor.isDestroyed) editor.destroy()
        }
      })
      container.remove()
      // What the app read leaves with the harness, as on a new start: the next case's mocks are read, not this case's cache.
      if (!keepReads) queryClient.clear()
      vi.restoreAllMocks()
    },
  }
}

function authUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    // Shared neutral signed-in user used by component tests that do not care about identity.
    id: 'user-1',
    email: 'user@example.com',
    nickname: 'User',
    avatarUrl: 'https://db.example/storage/v1/object/public/avatars/fixture-owner.fixture-agent.png',
    ...overrides,
  }
}

function TestChatStore({ value, children }: { value: ChatContextValue; children?: ReactNode }) {
  // What a composer keeps only in the store is the real thing: a stub would drop what it writes.
  const { draftMentions, setDraftMentions, draftQuotes, setDraftQuote, draftWhispers, setDraftWhisper, takeDraftAudience, returnDraftAudience } = useDraftStore()
  const { draftAttachments, setDraftAttachments } = useDraftAttachmentsStore()
  return createElement(ChatStoreProvider, { value: { ...value, draftMentions, setDraftMentions, draftAttachments, setDraftAttachments,
    draftQuotes, setDraftQuote, draftWhispers, setDraftWhisper, takeDraftAudience, returnDraftAudience } }, children)
}

/**
 * Contacts given are contacts read: the cells and lists the app would hold (lib/contactsReplicas), so no surface asks the
 * server. Written by key: a test that draws no contacts does not load what reads them.
 */
export function holdContacts(owner: string, contacts: readonly ContactUser[]): Pick<ChatContextValue, 'identitiesById' | 'profilesById'> {
  const idsOf = (type: 'human' | 'agent') => contacts.filter((contact) => (contact.type ?? 'human') === type).map((contact) => contact.id)
  queryClient.setQueryData(['friendIds', owner], idsOf('human'))
  queryClient.setQueryData(['friends', owner], idsOf('human'))
  queryClient.setQueryData(['ownedAgents', owner], idsOf('agent'))
  queryClient.setQueryData(['contactAliases', owner], Object.fromEntries(contacts.map((contact) => [contact.id, contact.alias ?? null])))
  return {
    identitiesById: Object.fromEntries(contacts.map((contact) => [contact.id, { type: 'human', ...contact }])) as ChatContextValue['identitiesById'],
    profilesById: Object.fromEntries(contacts.filter(hasProfile).map((contact) => [contact.id, contact])) as unknown as ChatContextValue['profilesById'],
  }
}

export async function renderWithAppProviders(
  harness: ReturnType<typeof createReactHarness>,
  node: ReactNode,
  options: {
    auth?: Partial<AuthUser> | null
    chat?: Partial<ChatContextValue>
    contacts?: Partial<ContactsContextValue>
    /** What 「新的请求」 lists (requestLists.ts). */
    requests?: import('./requestLists').RequestLists
    toast?: ToastContextValue['toast']
    /** Which shell tab is shown (ShellTabContext); surfaces read it themselves instead of an activeTab prop. */
    shellTab?: SidebarTab
  } = {},
) {
  // The replica follows the published session as the product does: the same signed-in user as AuthContext below.
  followRendererSession(options.auth === null ? 'SIGNED_OUT' : 'SIGNED_IN', options.auth === null ? null : authUser(options.auth).id)
  const held = options.auth !== null && options.contacts?.contacts ? holdContacts(authUser(options.auth).id, options.contacts.contacts) : undefined
  let tree = node
  if (options.requests) tree = createElement((await import('./requestLists')).WithRequestLists, { lists: options.requests, children: tree })
  tree = createElement(ShellTabContext.Provider, { value: createShellTabStore(options.shellTab ?? 'chats') }, tree)
  tree = createElement(TestChatStore, { value: chatStore({ ...chatWindowStub(options.auth?.id), ...held, ...options.chat }) }, tree)
  if (options.contacts || options.requests) {
    tree = createElement(ContactsContext.Provider, { value: contactsStore(options.contacts) }, tree)
  }
  tree = createElement(
    AuthContext.Provider,
    {
      value: {
        user: options.auth === null ? null : authUser(options.auth),
        loading: false,
        status: options.auth === null ? 'anonymous' : 'authenticated',
        updateUser: vi.fn(),
        logout: vi.fn(async () => ({ success: true })),
      },
    },
    createElement(
      ToastContext.Provider,
      { value: { toast: options.toast ?? vi.fn() } },
      tree,
    ),
  )
  await harness.render(tree)
}

export async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

export async function selectValue(select: HTMLSelectElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
    setter?.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await Promise.resolve()
  })
}

/** The select a person would call `name`: by its aria-label, or by the label that points at it. */
export function selectNamed(name: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('[role="combobox"]')].filter((element) =>
    (element.getAttribute('aria-label') ?? document.querySelector(`label[for="${element.id}"]`)?.textContent) === name)
  if (found.length !== 1) throw new Error(`${found.length} selects named "${name}"`)
  return found[0]!
}

/** Opens the named select and picks the option with this text, by keyboard as a person would. */
export async function chooseOption(name: string, option: string) {
  const press = (element: Element, key: string) => act(async () => { element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  const trigger = selectNamed(name)
  await act(async () => { trigger.focus() })
  await press(trigger, 'ArrowDown')
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  await waitForCondition(() => options().some((element) => element.textContent === option), `option "${option}" of "${name}"`)
  const chosen = options().find((element) => element.textContent === option)!
  await act(async () => { chosen.focus() })
  await press(chosen, 'Enter')
}

export async function clickElement(element: HTMLElement) {
  await act(async () => {
    element.click()
    await Promise.resolve()
  })
}

export async function fireContextMenu(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await Promise.resolve()
  })
}

// @@@1614 @@@1802 — flaky 修复统一件:固定延时赌异步就绪是全量并发下偶发假红的根源,一律改条件等待。
// timeout 取宽(只在真失败时才等满,慢环境兜底),interval 取密(成功路径几乎零额外延迟)。
// @@@1765 review — 共享 deferred:手动控制 promise 时序(并发/去重/挂死场景)。原先
// ChatProviderRealtime.test 与 runtimeBridgeImplStateMachine.test 各养一份,签名已开始漂移。
export function deferred<T = unknown>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve
    reject = innerReject
  })
  return { promise, resolve, reject }
}

export const WAIT = { timeout: 5000, interval: 20 }

export async function waitForCondition(cond: () => boolean, msg: string): Promise<void> {
  await vi.waitFor(() => {
    if (!cond()) throw new Error(msg)
  }, WAIT)
}

/** A row's unread fields: `count` unread messages from seq `firstSeq`, `calls` of them calling on you (no locator meant calls = count). */
export function unread(count: number, calls = count, firstSeq = 1): Pick<ChatItem, 'first_unread' | 'calls' | 'first_call'> {
  return { first_unread: count > 0 ? { message_id: `unread-${firstSeq}`, seq: firstSeq } : null, calls, first_call: null }
}

export function chat(overrides: Partial<ChatItem>): ChatItem {
  return {
    id: 'chat-1',
    kind: 'dm',
    status: 'active',
    avatar: 'https://db.example/storage/v1/object/public/avatars/fixture-owner.fixture-agent.png',
    name: 'Chat One',
    created_at: '2026-01-01T00:00:00.000Z',
    last_message_at: null,
    last_message_preview: null,
    first_unread: null,
    calls: 0,
    first_call: null,
    pinned_message_id: null,
    last_read_seq: 0,
    next_message_seq: 1,
    notification_level: 'all' satisfies NotificationLevel,
    is_muted: false,
    ...overrides,
  }
}

export function displayIdentity(id: string, overrides: Partial<DisplayIdentity> = {}): DisplayIdentity {
  return {
    id, type: 'human', display_name: id, avatar: null, gugu_number: null, bio: null,
    owner_user_id: null, desired_status: null, device_id: null,
    category: null, is_official: null, local_path: null, created_at: null, updated_at: null,
    ...overrides,
  }
}

export function message(overrides: Partial<MessageItem> = {}): MessageItem {
  return {
    id: 'message-1',
    chat_id: 'chat-1',
    sender_user_id: 'peer-1',
    to_user_ids: null,
    seq: 1,
    content: 'hello',
    content_type: 'text',
    reply_to_message_id: null,
    retracted_at: null,
    created_at: '2026-05-24T00:00:00.000Z',
    reactions: [],
    is_mine: false,
    delivered: true,
    delivery_status: null,
    local_send_state: null,
    ...overrides,
  }
}

export function device(
  deviceId: string,
  terminals: Device['capabilities']['terminals'],
  overrides: Partial<Device> = {},
): Device {
  return {
    device_id: deviceId,
    label: deviceId,
    hostname: `${deviceId}.local`,
    platform: 'darwin',
    status: 'online',
    last_seen_at: '2026-05-23T00:00:00.000Z',
    is_online: true,
    capabilities: { terminals, runtimes: ['codex'] },
    ...overrides,
  }
}

export function chatStore(overrides: Partial<ChatContextValue> = {}): ChatContextValue {
  const merged: ChatContextValue = {
    ...chatWindowStub(),
    getImRepository: async () => { throw new Error('test repository not configured') },
    subscribeAccountRevision: () => () => undefined,
    identitiesById: {},
    profilesById: {},
    chats: [],
    activeChatId: null,
    activeChat: null,
    messages: [],
    loadingChats: false,
    chatsLoadFailed: false,
    chatsRead: true,
    loadingMessages: false,
    messageWindowReady: true,
    messagesError: null,
    hasMoreOlder: false,
    loadingOlder: false,
    loadNewerMessages: async () => {},
    loadMessageAnchor: async () => {},
    markMessageVisible: () => {},
    returnToLatestMessages: async () => {},
    memberReadSeqs: {},
    memberJoinSeqs: {},
    drafts: {},
    draftMentions: {},
    draftAttachments: {},
    draftQuotes: {},
    setDraftQuote: vi.fn(),
    draftWhispers: {},
    setDraftWhisper: vi.fn(),
    takeDraftAudience: vi.fn(() => ({})),
    returnDraftAudience: vi.fn(() => true),
    openUnreadChat: vi.fn(async () => {}),
    jumpToUnreadEntry: vi.fn(async () => {}),
    setActiveChatId: vi.fn(),
    forwardMessage: vi.fn(async () => {}),
    createTopic: vi.fn(async () => { throw new Error('test topic creation not configured') }),
    sendAttachmentsToChat: vi.fn(async () => undefined),
    sendAttachments: vi.fn(async () => undefined),
    sendMessage: vi.fn(async () => undefined),
    sendMessageToChat: vi.fn(async () => undefined),
    retrySend: vi.fn(),
    discardSend: vi.fn(),
    toggleReaction: vi.fn(async () => {}),
    refreshChats: vi.fn(async () => {}),
    readChatRows: vi.fn(async () => []),
    refreshMessages: vi.fn(async () => {}),
    loadOlderMessages: vi.fn(async () => {}),
    setFollowingTail: vi.fn(),
    createGroupChat: vi.fn(async () => 'group-chat-1'),
    removeMessage: vi.fn(),
    deleteMessage: vi.fn(async () => {}),
    appendMessage: vi.fn(),
    upsertChat: vi.fn(),
    pinChat: vi.fn(),
    hideConversation: vi.fn(),
    deleteChat: vi.fn(async () => {}),
    leaveGroup: vi.fn(async () => {}),
    setChatNotificationLevel: vi.fn(),
    setAlias: vi.fn(),
    markRead: vi.fn(async () => {}),
    setDraft: vi.fn(),
    keepDraft: vi.fn(),
    setDraftMentions: vi.fn(),
    setDraftAttachments: vi.fn(),
    ...overrides,
  }
  return merged
}

export function contact(overrides: Partial<ContactUser>): ContactUser {
  return {
    id: 'contact-1',
    display_name: 'Contact One',
    avatar: 'https://db.example/storage/v1/object/public/avatars/fixture-owner.fixture-agent.png',
    email: 'contact@example.com',
    type: 'human',
    ...overrides,
  }
}

/** A contact whose profile was read too (@@@contact-profile). */
export function contactWithProfile(overrides: Partial<ContactWithProfile>): ContactWithProfile {
  return { bio: null, desired_status: null, device_id: null, ...contact(overrides), ...overrides } as ContactWithProfile
}

export function contactsStore(overrides: Partial<ContactsContextValue> = {}): ContactsContextValue {
  return {
    contacts: [],
    groups: [],
    groupChats: [],
    requests: [],
    requestFailures: [],
    pendingRequestCount: 0,
    requestsStatus: 'ready',
    sentRequests: [],
    loadingContacts: false,
    loadingGroups: false,
    contactsStatus: 'ready',
    groupChatsStatus: 'ready',
    sendRequest: vi.fn(async () => {}),
    refreshContacts: vi.fn(async () => {}),
    refreshGroups: vi.fn(async () => {}),
    refreshRequests: vi.fn(async () => {}),
    createGroup: vi.fn(async () => null),
    renameGroup: vi.fn(async () => {}),
    deleteGroup: vi.fn(async () => {}),
    updateContactAlias: vi.fn(async () => {}),
    setAgentDesiredStatus: vi.fn(async () => {}),
    updateAgentProfile: vi.fn(async () => {}),
    uploadAgentAvatar: vi.fn(async () => {}),
    removeOwnedAgent: vi.fn(async () => {}),
    removeContact: vi.fn(async () => {}),
    ...overrides,
  }
}

export function createNode(type: ElementType, props?: Record<string, unknown> | null, ...children: ReactNode[]) {
  return createElement(type, props, ...children)
}
