// @vitest-environment jsdom
// #5661 通讯录里的外部 Agent 只来自共同 active group。群和成员 id 来自会话投影,身份就是投影带回来的那份
// (投影只把身份已到的成员放进 member_user_ids),❌ 另拉一张群表、另读一遍身份。
import { act, useEffect } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createNode, createReactHarness, unread } from '../../../support/testHarness'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import type { AccountRevisionListener } from '../../../../apps/desktop/src/lib/accountRevisionCoordinator'
import { readEntries, setNotificationAccount, unreadCount } from '../../../../apps/desktop/src/lib/notification-center'

const { authUser, contactsServiceMock, identitiesById, putIdentitiesMock, getImRepositoryMock, refreshChatsMock, chatState, revisionHooks, managedRequests } = vi.hoisted(() => {
  const identitiesById = {} as Record<string, ContactUser>
  const putIdentitiesMock = vi.fn(async (identities: ContactUser[]) => {
    for (const identity of identities) identitiesById[identity.id] = identity
  })
  return {
    authUser: { id: 'user-1', email: 'user@example.test', nickname: 'User One' },
    identitiesById,
    putIdentitiesMock,
    getImRepositoryMock: vi.fn(async () => ({ putIdentities: putIdentitiesMock })),
    contactsServiceMock: {
      getContacts: vi.fn(),
      getContactGroups: vi.fn(),
      getReceivedRequests: vi.fn(),
      getSentRequests: vi.fn(),
      createContactGroup: vi.fn(),
      renameContactGroup: vi.fn(),
      deleteContactGroup: vi.fn(),
      updateContactAlias: vi.fn(),
      removeOwnedAgent: vi.fn(),
      updateOwnedAgentProfile: vi.fn(),
    },
    refreshChatsMock: vi.fn(),
    chatState: { chats: [] as unknown[] },
    revisionHooks: new Map<string, AccountRevisionListener>(),
    managedRequests: vi.fn(),
  }
})

vi.mock('../../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ user: authUser, loading: false }) }))
vi.mock('../../../../apps/desktop/src/store/chatContext', () => {
  const store = () => ({
    refreshChats: refreshChatsMock,
    chats: chatState.chats,
    loadingChats: false,
    chatsLoadFailed: false,
    deleteChat: vi.fn(),
    patchChat: vi.fn(),
    identitiesById,
    getImRepository: getImRepositoryMock,
    subscribeAccountRevision: (event: string, listener: AccountRevisionListener) => {
      revisionHooks.set(event, listener)
      return () => { revisionHooks.delete(event) }
    },
  })
  return { useChatStore: store, useChatStoreReader: () => store, useStoreValueBy: <T>(read: (value: ReturnType<typeof store>) => T) => read(store()) }
})
// The contacts replicas publish identities through the account's IM library.
vi.mock('../../../../apps/desktop/src/lib/imRepository', async (original) => ({ ...(await original<object>()), openedImRepository: () => getImRepositoryMock() }))
vi.mock('../../../../apps/desktop/src/lib/contacts', () => ({ contactsService: contactsServiceMock }))
vi.mock('../../../../apps/desktop/src/lib/groupInvitations', async (original) => ({ ...(await original<object>()), listGroupInvitations: async () => [] }))

const { renameOnHost, notify } = vi.hoisted(() => ({ renameOnHost: vi.fn(), notify: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/groupJoinRequests', async (original) => ({
  ...await original<object>(), listManagedGroupJoinRequests: managedRequests,
}))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: {} }))
vi.mock('../../../../apps/desktop/src/lib/archiveOwnedAgent', () => ({ renameOwnedAgent: renameOnHost }))
vi.mock('../../../../apps/desktop/src/lib/notices', () => ({ notify }))
// Whether the renamed agent is the personal assistant is read from the backend; none of these cases is about the
// assistant, and the real read waits out its network retries (24 s per rename).
vi.mock('../../../../apps/desktop/src/lib/retiredAssistant', async (original) => ({ ...(await original<object>()),
  retiredAssistant: { fetch: async () => ({ agentId: null, provisionDeviceId: null }), refresh: async () => {} } }))
const { readRequiredDisplayIdentitiesMock } = vi.hoisted(() => ({ readRequiredDisplayIdentitiesMock: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({ readRequiredDisplayIdentities: readRequiredDisplayIdentitiesMock }))
// The private identity_removed channel is not under test here; keep it off the real realtime socket.
vi.mock('../../../../apps/desktop/src/hooks/useIdentityLifecycle', () => ({ useIdentityLifecycle: vi.fn() }))

import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
import { ContactsProvider } from '../../../../apps/desktop/src/store/contacts'
import { groupJoinRequests } from '../../../../apps/desktop/src/lib/contactsReplicas'
import { readPerfCounters } from '../../../../apps/desktop/src/lib/perfCounters'
import { useContactsStore, type ContactsContextValue } from '../../../../apps/desktop/src/store/contactsContext'
import { UI_EVENTS } from '../../../../apps/desktop/src/lib/uiEvents'

let store: ContactsContextValue | null = null
function Capture() {
  // The real NeedsYouHost attaches the notification account as a descendant of ContactsProvider.
  useEffect(() => { setNotificationAccount(authUser.id) }, [])
  store = useContactsStore()
  return null
}

async function flushReact(): Promise<void> {
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}

async function renderProvider(active = true) {
  const harness = createReactHarness()
  await harness.render(createNode(ContactsProvider, { active }, createNode(Capture)))
  await flushReact()
  return harness
}

const sharedGroupAgent: ContactUser = {
  id: 'shared-agent',
  display_name: 'Shared Agent',
  avatar: null,
  bio: null,
  type: 'agent',
  owner_user_id: 'other-owner',
}
const sharedGroupRow = {
  id: 'group-1', kind: 'group' as const, status: 'active' as const, name: 'Small group', created_at: '2026-10-01T00:00:00Z',
  last_message_at: null, last_message_preview: null, ...unread(0), pinned_message_id: null, last_read_seq: 0, next_message_seq: 1,
  member_user_ids: ['user-1', 'other-owner', sharedGroupAgent.id],
}

beforeEach(() => {
  queryClient.clear()
  followRendererSession('SIGNED_IN', authUser.id)
  renameOnHost.mockReset().mockResolvedValue({ deviceId: 'device-1' })
  notify.mockReset()
  store = null
  for (const id of Object.keys(identitiesById)) delete identitiesById[id]
  putIdentitiesMock.mockReset().mockImplementation(async (identities: ContactUser[]) => {
    for (const identity of identities) identitiesById[identity.id] = identity
  })
  getImRepositoryMock.mockClear()
  for (const fn of Object.values(contactsServiceMock)) (fn as ReturnType<typeof vi.fn>).mockReset()
  refreshChatsMock.mockReset().mockResolvedValue(undefined)
  chatState.chats.length = 0
  revisionHooks.clear()
  managedRequests.mockReset().mockResolvedValue([])
  setNotificationAccount(null)
  localStorage.clear()
  contactsServiceMock.getContacts.mockResolvedValue([])
  contactsServiceMock.getContactGroups.mockResolvedValue([])
  contactsServiceMock.getReceivedRequests.mockResolvedValue([])
  contactsServiceMock.getSentRequests.mockResolvedValue([])
  contactsServiceMock.updateContactAlias.mockResolvedValue(undefined)
  contactsServiceMock.removeOwnedAgent.mockResolvedValue(undefined)
  readRequiredDisplayIdentitiesMock.mockReset().mockImplementation(async (ids: string[]) =>
    ids.map((id) => ({ id, display_name: id, avatar: null, bio: null, type: 'agent', removed_at: '2026-10-31T00:00:00Z' })))
})

describe('ContactsProvider shared-group Agent projection', () => {
  it('publishes an external Agent from an active group row of the chat projection, with the identity the projection carries', async () => {
    const before = readPerfCounters().contactsProviderRenders
    identitiesById[sharedGroupAgent.id] = sharedGroupAgent
    identitiesById['other-owner'] = { id: 'other-owner', display_name: 'Owner', avatar: null, bio: null, type: 'human' }
    chatState.chats.push(sharedGroupRow)
    const harness = await renderProvider()

    try {
      expect(readPerfCounters().contactsProviderRenders).toBeGreaterThan(before)
      expect(store?.sharedGroupAgents).toEqual([sharedGroupAgent])
      expect(store?.groupChats.map((group) => group.id)).toEqual(['group-1'])
      expect(store?.contacts).toEqual([])
      expect(store?.groupChatsStatus).toBe('ready')
    } finally {
      harness.cleanup()
    }
  })
})


describe('ContactsProvider keeps an unchanged contact the same object across a full re-read', () => {
  it('a refetch that renames one agent replaces that contact only; the rest stay the objects rows already hold', async () => {
    const agent = (id: string, name: string): ContactUser => ({ id, display_name: name, avatar: null, bio: null, type: 'agent', owner_user_id: 'user-1' })
    contactsServiceMock.getContacts.mockResolvedValueOnce([agent('a', 'A'), agent('b', 'B'), agent('c', 'C')])
    const harness = await renderProvider()
    try {
      const before = store!.contacts
      expect(before.map((c) => c.display_name)).toEqual(['A', 'B', 'C'])
      contactsServiceMock.getContacts.mockResolvedValueOnce([agent('a', 'A'), agent('b', 'B2'), agent('c', 'C')])
      await act(async () => { await store!.refreshContacts() })
      const after = store!.contacts
      expect(after.map((c) => c.display_name)).toEqual(['A', 'B2', 'C'])
      expect(after[0]).toBe(before[0])
      expect(after[1]).not.toBe(before[1])
      expect(after[2]).toBe(before[2])
    } finally { harness.cleanup() }
  })
})

// My agent's name is its task's name: a task on this device is renamed on its host (renameOwnedAgent → sessions.renameSession,
// the same rename the tab and the sidebar make); a task elsewhere or none (renameOwnedAgent → null) is renamed on the identity.
describe('agent rename has one path #6021', () => {
  it('renames on the task host and never writes the name to the identity itself', async () => {
    const harness = await renderProvider()
    try {
      await act(async () => { await store!.updateAgentProfile(sharedGroupAgent.id, { name: '  新名字  ' }) })
      expect(renameOnHost).toHaveBeenCalledExactlyOnceWith(sharedGroupAgent.id, '新名字')
      expect(contactsServiceMock.updateOwnedAgentProfile).not.toHaveBeenCalled()
      expect(refreshChatsMock).toHaveBeenCalledOnce()
    } finally { harness.cleanup() }
  })
  it('renames an agent whose task is elsewhere, or that has none, on its identity', async () => {
    const updated = { ...sharedGroupAgent, owner_user_id: 'user-1', display_name: '新名字' }
    renameOnHost.mockResolvedValue(null)
    contactsServiceMock.updateOwnedAgentProfile.mockResolvedValue(updated)
    const harness = await renderProvider()
    try {
      await act(async () => { await store!.updateAgentProfile(updated.id, { name: '新名字' }) })
      expect(contactsServiceMock.updateOwnedAgentProfile).toHaveBeenCalledWith(updated.id, { display_name: '新名字' })
      expect(identitiesById[updated.id]).toEqual(updated)
    } finally { harness.cleanup() }
  })
  it('a host that cannot be reached fails loudly and changes nothing', async () => {
    renameOnHost.mockRejectedValue(new Error('The task host could not be reached; reconnect and retry.'))
    const harness = await renderProvider()
    try {
      await expect(store!.updateAgentProfile('agent-1', { name: 'New' })).rejects.toThrow('could not be reached')
      expect(contactsServiceMock.updateOwnedAgentProfile).not.toHaveBeenCalled()
      expect(refreshChatsMock).not.toHaveBeenCalled()
    } finally { harness.cleanup() }
  })
})
vi.mock('../../../../apps/desktop/src/lib/groupInvitations', () => ({ listGroupInvitations: vi.fn(async () => []) }))

// 3d93c66cf / 11bc42194: the task host owns archiving (incl. the local footprint); the renderer publishes the
// archived identity, invalidates caches and re-reads authority. It never calls the local footprint release.
describe('confirmed Agent deletion has one identity receipt', () => {
  it('returns the archive receipt without emitting per-agent toasts during a compound user action', async () => {
    let finishIdentityRead!: () => void
    readRequiredDisplayIdentitiesMock.mockImplementationOnce((ids: string[]) => new Promise(resolve => {
      finishIdentityRead = () => resolve(ids.map((id) => ({ id, display_name: id, avatar: null, bio: null, type: 'agent' })))
    }))
    const harness = await renderProvider()
    try {
      let removal!: Promise<void>
      await act(async () => { removal = store!.removeOwnedAgent('agent-1', { removeSocialIdentity: true }); await Promise.resolve() })
      expect(contactsServiceMock.removeOwnedAgent).toHaveBeenCalledExactlyOnceWith('agent-1', { removeSocialIdentity: true })
      expect(notify).not.toHaveBeenCalled()
      await act(async () => { finishIdentityRead(); await removal })
      expect(putIdentitiesMock).toHaveBeenCalledWith([expect.objectContaining({ id: 'agent-1' })])
      await act(async () => { await store!.removeOwnedAgent('agent-2') })
      expect(contactsServiceMock.removeOwnedAgent).toHaveBeenLastCalledWith('agent-2', undefined)
      expect(notify).not.toHaveBeenCalled()
    } finally { harness.cleanup() }
  })
  it('does not report a rejected archive as success or publish/refresh anything', async () => {
    contactsServiceMock.removeOwnedAgent.mockRejectedValue(new Error('identity denied'))
    const harness = await renderProvider()
    const invalidated: unknown[] = []
    const onInvalidated = (event: Event) => invalidated.push((event as CustomEvent).detail)
    window.addEventListener(UI_EVENTS.identityInvalidated, onInvalidated)
    try {
      const contactReads = contactsServiceMock.getContacts.mock.calls.length
      const chatRefreshes = refreshChatsMock.mock.calls.length
      await expect(store!.removeOwnedAgent('agent-1')).rejects.toThrow('identity denied')
      expect(notify).not.toHaveBeenCalled()
      expect(readRequiredDisplayIdentitiesMock).not.toHaveBeenCalledWith(['agent-1'])
      expect(invalidated).toEqual([])
      expect(contactsServiceMock.getContacts.mock.calls.length).toBe(contactReads)
      expect(refreshChatsMock.mock.calls.length).toBe(chatRefreshes)
    } finally {
      window.removeEventListener(UI_EVENTS.identityInvalidated, onInvalidated)
      harness.cleanup()
    }
  })
  it('preserves the success receipt when post-archive refresh fails', async () => {
    const harness = await renderProvider()
    try {
      refreshChatsMock.mockRejectedValue(new Error('refresh unavailable'))
      await act(async () => { await expect(store!.removeOwnedAgent('agent-1')).resolves.toBeUndefined() })
      expect(notify).not.toHaveBeenCalled()
    } finally { harness.cleanup() }
  })
})

describe('the identity prune keeps what the contacts domain names', () => {
  it('a friend request sender stays: its identity is named by the request, not only by contacts', async () => {
    const { useIdentityLifecycle } = await import('../../../../apps/desktop/src/hooks/useIdentityLifecycle')
    const lifecycle = vi.mocked(useIdentityLifecycle)
    lifecycle.mockClear()
    contactsServiceMock.getContacts.mockResolvedValue([{ ...sharedGroupAgent, id: 'friend-1', type: 'human', owner_user_id: null }])
    contactsServiceMock.getReceivedRequests.mockResolvedValue([{ id: 'req-1', sender_id: 'sender-1', receiver_id: 'user-1', message: null, status: 'pending', created_at: '2026-11-21T00:00:00Z' }])
    contactsServiceMock.getSentRequests.mockResolvedValue([{ id: 'req-2', sender_id: 'user-1', receiver_id: 'asked-1', message: null, status: 'pending', created_at: '2026-11-21T00:00:00Z' }])
    const harness = await renderProvider()
    try {
      await flushReact()
      const keep = lifecycle.mock.calls.at(-1)![3]()
      expect(keep).toEqual(expect.arrayContaining(['friend-1', 'sender-1', 'asked-1']))
    } finally { harness.cleanup() }
  })
})

describe('ContactsProvider read and action boundaries', () => {
  it('keeps contact reads idle while the provider is inactive', async () => {
    const harness = await renderProvider(false)
    try {
      expect(store?.contactsStatus).toBe('idle')
      expect(store?.requestsStatus).toBe('idle')
      expect(store?.groupChatsStatus).toBe('idle')
      expect(contactsServiceMock.getContacts).not.toHaveBeenCalled()
      expect(contactsServiceMock.getContactGroups).not.toHaveBeenCalled()
      expect(contactsServiceMock.getReceivedRequests).not.toHaveBeenCalled()
    } finally { harness.cleanup() }
  })

  it('writes alias input to the service and projects the normalized alias locally', async () => {
    const friend: ContactUser = { ...sharedGroupAgent, id: 'friend', type: 'human', owner_user_id: null }
    contactsServiceMock.getContacts.mockResolvedValue([friend])
    const harness = await renderProvider()
    try {
      await act(async () => { await store!.updateContactAlias(friend.id, '  Colleague  ') })
      expect(contactsServiceMock.updateContactAlias).toHaveBeenLastCalledWith(authUser.id, friend.id, '  Colleague  ')
      expect(store?.contacts[0]?.alias).toBe('Colleague')
      await act(async () => { await store!.updateContactAlias(friend.id, '  ') })
      expect(store?.contacts[0]?.alias).toBeNull()
      expect(refreshChatsMock).toHaveBeenCalledTimes(2)
    } finally { harness.cleanup() }
  })

  it('projects a created, renamed and deleted contact group without rereading the group list', async () => {
    const group = {
      id: 'contact-group',
      owner_user_id: authUser.id,
      name: 'Work',
      sort_order: 1,
      contactIds: [],
      created_at: '2026-11-21T00:00:00Z',
      updated_at: '2026-11-21T00:00:00Z',
    }
    contactsServiceMock.createContactGroup.mockResolvedValue(group)
    const harness = await renderProvider()
    try {
      expect(store?.groups).toEqual([])
      const reads = contactsServiceMock.getContactGroups.mock.calls.length
      await act(async () => { await expect(store!.createGroup('Work')).resolves.toBe(group.id) })
      expect(contactsServiceMock.createContactGroup).toHaveBeenCalledWith(authUser.id, 'Work')
      expect(store?.groups).toEqual([group])
      await act(async () => { await store!.renameGroup(group.id, '  Team  ') })
      expect(contactsServiceMock.renameContactGroup).toHaveBeenCalledWith(group.id, '  Team  ')
      expect(store?.groups[0]?.name).toBe('Team')
      await act(async () => { await store!.deleteGroup(group.id) })
      expect(contactsServiceMock.deleteContactGroup).toHaveBeenCalledWith(group.id)
      expect(store?.groups).toEqual([])
      expect(contactsServiceMock.getContactGroups).toHaveBeenCalledTimes(reads)
    } finally { harness.cleanup() }
  })
})

const pendingJoin = () => ({
    id: 'join-controlled', chat_id: 'group-1', requester_user_id: 'sender-join', requester_type: 'human' as const,
    requester_name: 'Requester', requester_avatar: null, requested_by_user_id: null, message: null, status: 'pending' as const,
    created_at: new Date().toISOString(), group: { id: 'group-1', name: 'Project', avatar_url: null },
})

it('publishes the first authorised reading when the shell and contacts mount together, without a second revision', async () => {
  const join = pendingJoin()
  chatState.chats.push({ ...sharedGroupRow, my_role: 'admin' })
  // Exercise the earliest possible value: it exists on the first render, before account registration.
  groupJoinRequests.set(['group-1'], [join])
  managedRequests.mockResolvedValue([join])
  const harness = await renderProvider()
  try {
    expect(readEntries()).toMatchObject([{ key: `group-join-request:${join.id}`, read: false }])
    expect(unreadCount()).toBe(1)
  } finally { harness.cleanup() }
})

it('reads the actual Contacts revision listener and publishes only authorized join requests, without mounting its panel', async () => {
  const join = pendingJoin()
  chatState.chats.push({ ...sharedGroupRow, my_role: 'admin' })
  const harness = await renderProvider()
  try {
    const relay = revisionHooks.get('friend_requests_changed')
    expect(relay).toBeDefined()
    expect(readEntries()).toHaveLength(0)
    managedRequests.mockResolvedValue([join])
    await act(async () => { await relay!([{ revision: '41', event: 'friend_requests_changed', payload: { join_request_id: join.id } }]) })
    expect(readEntries()).toMatchObject([{ key: `group-join-request:${join.id}`, read: false }])
    expect(unreadCount()).toBe(1)
    // The same topic also wakes the applicant / former admin. The authorised read, not an operation id,
    // is what can add an item. A lost seat must remove the earlier request rather than leak a stale row.
    managedRequests.mockResolvedValue([])
    await act(async () => { await relay!([{ revision: '42', event: 'friend_requests_changed', payload: { join_request_id: 'unrelated' } }]) })
    expect(readEntries()).toHaveLength(0)
    expect(unreadCount()).toBe(0)
  } finally { harness.cleanup() }
})
