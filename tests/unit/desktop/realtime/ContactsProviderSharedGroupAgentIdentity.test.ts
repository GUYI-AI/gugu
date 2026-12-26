// @vitest-environment jsdom
// #5661 通讯录里的外部 Agent 只来自共同 active group。群来自会话投影,成员 id 来自它的名册(@@@roster-cell),
// 身份就是本地那份,❌ 另拉一张群表、另读一遍身份。
import { act, useEffect } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createNode, createReactHarness, unread } from '../../../support/testHarness'
import type { ContactUser, FriendRequest } from '@gugu/core/shared/types/contacts'
import type { AccountRevisionListener } from '../../../../apps/desktop/src/lib/account/accountLog'
import { markEntryRead, readEntries, setNotificationAccount } from '../../../../apps/desktop/src/lib/notification-center'

const { authUser, contactsServiceMock, identitiesById, putIdentitiesMock, getImRepositoryMock, chatState, revisionHooks, managedRequests } = vi.hoisted(() => {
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
      getFriendIds: vi.fn(),
      getContactAliases: vi.fn(),
      getContactGroups: vi.fn(),
      getPendingRequests: vi.fn(),
      getDecidedRequests: vi.fn(),
      createContactGroup: vi.fn(),
      renameContactGroup: vi.fn(),
      deleteContactGroup: vi.fn(),
      updateContactAlias: vi.fn(),
      removeOwnedAgent: vi.fn(),
      updateOwnedAgentProfile: vi.fn(),
    },
    chatState: { chats: [] as unknown[], chatsRead: true },
    revisionHooks: new Map<string, AccountRevisionListener>(),
    managedRequests: vi.fn(),
  }
})

vi.mock('../../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ user: authUser, loading: false }) }))
vi.mock('../../../../apps/desktop/src/store/chatContext', () => {
  const store = () => ({
    chats: chatState.chats,
    loadingChats: false,
    chatsLoadFailed: false,
    chatsRead: chatState.chatsRead,
    deleteChat: vi.fn(),
    patchChat: vi.fn(),
    identitiesById,
    profilesById: {},
    setAlias: setAliasMock,
    getImRepository: getImRepositoryMock,
    subscribeAccountRevision: (events: string | readonly string[], listener: AccountRevisionListener) => {
      const names = typeof events === 'string' ? [events] : events
      for (const name of names) revisionHooks.set(name, listener)
      return () => { for (const name of names) revisionHooks.delete(name) }
    },
  })
  return { useChatStore: store, useChatStoreReader: () => store, useStoreValueBy: <T>(read: (value: ReturnType<typeof store>) => T) => read(store()) }
})
// The contacts replicas publish identities through the account's IM library.
vi.mock('../../../../apps/desktop/src/lib/imRepository', async (original) => ({ ...(await original<object>()), openedImRepository: () => getImRepositoryMock() }))
vi.mock('../../../../apps/desktop/src/lib/contacts', () => ({ contactsService: contactsServiceMock }))
const { invitationsMock } = vi.hoisted(() => ({ invitationsMock: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/groupInvitations', async (original) => ({ ...(await original<object>()), listGroupInvitations: () => invitationsMock() }))
vi.mock('../../../../apps/desktop/src/lib/groupJoinRequests', async (original) => ({
  ...await original<object>(), listManagedGroupJoinRequests: managedRequests,
}))

const { setAliasMock } = vi.hoisted(() => ({ setAliasMock: vi.fn() }))
const { renameOnHost, notify } = vi.hoisted(() => ({ renameOnHost: vi.fn(), notify: vi.fn() }))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: {} }))
vi.mock('../../../../apps/desktop/src/lib/archiveOwnedAgent', () => ({ renameOwnedAgent: renameOnHost }))
vi.mock('../../../../apps/desktop/src/lib/notices', () => ({ notify }))
const { readPeopleMock, readOwnedMock } = vi.hoisted(() => ({ readPeopleMock: vi.fn(), readOwnedMock: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({ readDisplayIdentities: readPeopleMock, readRequiredDisplayIdentities: readPeopleMock, readOwnedDisplayIdentities: readOwnedMock }))

import { contactGroups } from '../../../../apps/desktop/src/lib/contactsReplicas'
import { useReadContacts } from '../../../../apps/desktop/src/hooks/useReadContacts'
import { followRendererSession, queryClient, useReplica } from '../../../../apps/desktop/src/lib/replica'
import { ContactsProvider } from '../../../../apps/desktop/src/store/contacts'
import { readPerfCounters } from '../../../../apps/desktop/src/lib/perfCounters'
import { useContactsStore, type ContactsContextValue } from '../../../../apps/desktop/src/store/contactsContext'
import { useSharedGroupAgents } from '../../../../apps/desktop/src/store/sharedGroupAgents'
import { bindMembers } from '../../../support/rosterCells'

let store: ContactsContextValue | null = null
function Capture() {
  store = useContactsStore()
  // A surface that lists the contacts, as the contacts page: it reads them and their groups.
  useReadContacts()
  useReplica(contactGroups, [])
  return null
}

async function flushReact(): Promise<void> {
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}

async function renderProvider(active = true, Reader = Capture) {
  const harness = createReactHarness()
  await harness.render(createNode(ContactsProvider, { active }, createNode(Capture), Reader === Capture ? null : createNode(Reader)))
  await flushReact()
  return harness
}

const sharedGroupAgent: ContactUser = {
  id: 'shared-agent',
  display_name: 'Shared Agent',
  avatar: null,
  type: 'agent',
  owner_user_id: 'other-owner',
}
const sharedGroupRow = {
  id: 'group-1', kind: 'group' as const, status: 'active' as const, name: 'Small group', created_at: '2026-10-01T00:00:00Z',
  last_message_at: null, last_message_preview: null, ...unread(0), pinned_message_id: null, last_read_seq: 0, next_message_seq: 1,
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
  chatState.chats.length = 0
  chatState.chatsRead = true
  revisionHooks.clear()
  managedRequests.mockReset().mockResolvedValue([])
  invitationsMock.mockReset().mockResolvedValue([])
  setNotificationAccount(null)
  localStorage.clear()
  contactsServiceMock.getFriendIds.mockResolvedValue([])
  contactsServiceMock.getContactAliases.mockResolvedValue({})
  readOwnedMock.mockReset().mockResolvedValue([])
  contactsServiceMock.getContactGroups.mockResolvedValue([])
  contactsServiceMock.getPendingRequests.mockResolvedValue([])
  contactsServiceMock.getDecidedRequests.mockResolvedValue([])
  contactsServiceMock.updateContactAlias.mockResolvedValue(undefined)
  contactsServiceMock.removeOwnedAgent.mockResolvedValue(undefined)
  readPeopleMock.mockReset().mockImplementation(async (ids: string[]) =>
    ids.map((id) => ({ id, display_name: id, avatar: null, type: 'agent', removed_at: '2026-10-31T00:00:00Z' })))
})

describe('shared-group Agents', () => {
  it('an external Agent sitting in one of my groups, with the identity held here', async () => {
    const before = readPerfCounters().contactsProviderRenders
    identitiesById[sharedGroupAgent.id] = sharedGroupAgent
    identitiesById['other-owner'] = { id: 'other-owner', display_name: 'Owner', avatar: null, type: 'human' }
    chatState.chats.push(sharedGroupRow)
    const unbind = bindMembers('user-1', { [sharedGroupRow.id]: ['user-1', 'other-owner', sharedGroupAgent.id] })
    let shared: ContactUser[] = []
    const Shared = () => { shared = useSharedGroupAgents(true); return null }
    const harness = await renderProvider(true, Shared)

    try {
      expect(readPerfCounters().contactsProviderRenders).toBeGreaterThan(before)
      expect(shared).toEqual([sharedGroupAgent])
      expect(store?.groupChats.map((group) => group.id)).toEqual(['group-1'])
      expect(store?.contacts).toEqual([])
      expect(store?.groupChatsStatus).toBe('ready')
    } finally {
      harness.cleanup()
      unbind()
    }
  })
})


describe('ContactsProvider keeps an unchanged contact the same object across a full re-read', () => {
  it('a refetch that renames one agent replaces that contact only; the rest stay the objects rows already hold', async () => {
    const agent = (id: string, name: string): ContactUser => ({ id, display_name: name, avatar: null, type: 'agent', owner_user_id: 'user-1' })
    readOwnedMock.mockResolvedValueOnce([agent('a', 'A'), agent('b', 'B'), agent('c', 'C')])
    const harness = await renderProvider()
    try {
      const before = store!.contacts
      expect(before.map((c) => c.display_name)).toEqual(['A', 'B', 'C'])
      readOwnedMock.mockResolvedValueOnce([agent('a', 'A'), agent('b', 'B2'), agent('c', 'C')])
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
    } finally { harness.cleanup() }
  })
})

// 3d93c66cf / 11bc42194: the task host owns archiving (incl. the local footprint); the renderer publishes the
// archived identity, invalidates caches and re-reads authority. It never calls the local footprint release.
describe('confirmed Agent deletion has one identity receipt', () => {
  it('returns the archive receipt without emitting per-agent toasts during a compound user action', async () => {
    let finishIdentityRead!: () => void
    const harness = await renderProvider()
    readPeopleMock.mockImplementationOnce((ids: string[]) => new Promise(resolve => {
      finishIdentityRead = () => resolve(ids.map((id) => ({ id, display_name: id, avatar: null, type: 'agent' })))
    }))
    try {
      let removal!: Promise<void>
      await act(async () => { removal = store!.removeOwnedAgent('agent-1', { removeSocialIdentity: true }); await Promise.resolve() })
      expect(contactsServiceMock.removeOwnedAgent).toHaveBeenCalledExactlyOnceWith('agent-1', { removeSocialIdentity: true })
      expect(notify).not.toHaveBeenCalled()
      await act(async () => { finishIdentityRead(); await removal })
      expect(putIdentitiesMock).toHaveBeenCalledWith([expect.objectContaining({ id: 'agent-1' })], expect.any(Number))
      await act(async () => { await store!.removeOwnedAgent('agent-2') })
      expect(contactsServiceMock.removeOwnedAgent).toHaveBeenLastCalledWith('agent-2', undefined)
      expect(notify).not.toHaveBeenCalled()
    } finally { harness.cleanup() }
  })
  it('preserves a confirmed archive when refreshing contact groups fails', async () => {
    const harness = await renderProvider()
    try {
      const groups = contactsServiceMock.getContactGroups
      groups.mockClear().mockRejectedValue(new Error('refresh unavailable'))
      await act(async () => { await expect(store!.removeOwnedAgent('agent-1')).resolves.toBeUndefined() })
      expect(contactsServiceMock.removeOwnedAgent).toHaveBeenCalledExactlyOnceWith('agent-1', undefined)
      expect(groups).toHaveBeenCalledWith(authUser.id, expect.any(AbortSignal))
      expect(notify).not.toHaveBeenCalled()
    } finally { harness.cleanup() }
  })
  it('does not report a rejected archive as success or publish/refresh anything', async () => {
    contactsServiceMock.removeOwnedAgent.mockRejectedValue(new Error('identity denied'))
    const harness = await renderProvider()
    try {
      const contactReads = readOwnedMock.mock.calls.length
      await expect(store!.removeOwnedAgent('agent-1')).rejects.toThrow('identity denied')
      expect(notify).not.toHaveBeenCalled()
      expect(readPeopleMock).not.toHaveBeenCalledWith(['agent-1'])
      expect(readOwnedMock.mock.calls.length).toBe(contactReads)
    } finally {
      harness.cleanup()
    }
  })
})

describe('ContactsProvider read and action boundaries', () => {
  it('keeps contact reads idle while the provider is inactive', async () => {
    const harness = await renderProvider(false)
    try {
      expect(store?.contactsStatus).toBe('idle')
      expect(store?.requestsStatus).toBe('idle')
      expect(store?.groupChatsStatus).toBe('idle')
      expect(store?.contacts).toEqual([])
      expect(contactsServiceMock.getPendingRequests).not.toHaveBeenCalled()
    } finally { harness.cleanup() }
  })

  it('writes alias input to the service and projects the normalized alias locally', async () => {
    const friend: ContactUser = { ...sharedGroupAgent, id: 'friend', type: 'human', owner_user_id: null }
    contactsServiceMock.getFriendIds.mockResolvedValue([friend.id])
    readPeopleMock.mockResolvedValue([friend])
    const harness = await renderProvider()
    try {
      await act(async () => { await store!.updateContactAlias(friend.id, '  Colleague  ') })
      expect(contactsServiceMock.updateContactAlias).toHaveBeenLastCalledWith(authUser.id, friend.id, '  Colleague  ')
      expect(store?.contacts[0]?.alias).toBe('Colleague')
      expect(setAliasMock).toHaveBeenLastCalledWith({ personId: friend.id }, 'Colleague') // and the list's own row of them
      await act(async () => { await store!.updateContactAlias(friend.id, '  ') })
      expect(store?.contacts[0]?.alias).toBeNull()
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

// #5160: a managed group's join requests reach the notifications without the contacts page; the bell is no reason to
// read the contact lists (owner #1020).
const pendingJoin = () => ({
  id: 'join-controlled', chat_id: 'group-1', requester_user_id: 'sender-join', requester_type: 'human' as const,
  requester_name: 'Requester', requester_avatar: null, requested_by_user_id: null, message: null, status: 'pending' as const,
  created_at: new Date().toISOString(), group: { id: 'group-1', name: 'Project', avatar_url: null },
})
/** The centre's join request items: other notices of the run may share it, and are none of these cases'. */
const joinEntries = () => readEntries().filter(entry => entry.kind === 'group-join-request')
const unreadJoins = () => joinEntries().filter(entry => !entry.read).length
/** No contacts page: the shell's notification host, attached under ContactsProvider as the real NeedsYouHost is. */
function ShellOnly() {
  useEffect(() => { setNotificationAccount(authUser.id) }, [])
  return null
}
async function renderShell() {
  const harness = createReactHarness()
  await harness.render(createNode(ContactsProvider, { active: true }, createNode(ShellOnly)))
  await flushReact()
  return harness
}

it('publishes the first reading of my managed groups\' join requests, and reads no contact list for it', async () => {
  const join = pendingJoin()
  chatState.chats.push({ ...sharedGroupRow, my_role: 'admin' })
  managedRequests.mockResolvedValue([join])
  const harness = await renderShell()
  try {
    await flushReact()
    expect(joinEntries()).toMatchObject([{ key: `group-join-request:${join.id}`, read: false }])
    expect(unreadJoins()).toBe(1)
    expect(contactsServiceMock.getFriendIds).not.toHaveBeenCalled()
    expect(contactsServiceMock.getContactAliases).not.toHaveBeenCalled()
    expect(readOwnedMock).not.toHaveBeenCalled()
  } finally { harness.cleanup() }
})

it('a request change read again publishes only the join requests I may see, without the contacts page', async () => {
  const join = pendingJoin()
  chatState.chats.push({ ...sharedGroupRow, my_role: 'admin' })
  const harness = await renderShell()
  try {
    const relay = revisionHooks.get('friend_requests_changed')
    expect(relay).toBeDefined()
    expect(joinEntries()).toHaveLength(0)
    managedRequests.mockResolvedValue([join])
    await act(async () => { await relay!([{ revision: '41', event: 'friend_requests_changed', payload: { join_request_id: join.id } }]) })
    await flushReact()
    expect(joinEntries()).toMatchObject([{ key: `group-join-request:${join.id}`, read: false }])
    expect(unreadJoins()).toBe(1)
    // The same topic also wakes the applicant or a former admin: the authorised read, not the event, adds an item, and a
    // lost seat takes the earlier request away.
    managedRequests.mockResolvedValue([])
    await act(async () => { await relay!([{ revision: '42', event: 'friend_requests_changed', payload: { join_request_id: 'unrelated' } }]) })
    await flushReact()
    expect(joinEntries()).toHaveLength(0)
    expect(unreadJoins()).toBe(0)
  } finally { harness.cleanup() }
})

// owner work msg:5c7899c0: a friend request and a group invitation reach the bell as the join requests do, from the same
// reading the requests badge counts, without the contacts page.
const requestEntries = () => readEntries().filter(entry => entry.kind === 'group-join-request')
const friendRequest = (overrides: Partial<FriendRequest> = {}): FriendRequest => ({
  id: 'fr-1', sender_id: 'sender-human', receiver_id: authUser.id, message: null, status: 'pending', created_at: new Date().toISOString(), ...overrides,
})
const invitation = () => ({
  id: 'inv-1', chat_id: 'group-9', group_name: 'Invited group', inviter_user_id: 'inviter-1', inviter_type: 'human' as const, inviter_name: 'Inviter',
  inviter_owner_name: '', invitee_user_id: authUser.id, invitee_name: 'User One', invitee_type: 'human' as const, decision_user_id: authUser.id,
  owner_will_join: false, message: 'Come along', status: 'pending' as const, created_at: new Date().toISOString(),
})

it('puts received friend requests and group invitations in the bell, unread, saying what each asks; my own requests stay out', async () => {
  readPeopleMock.mockImplementation(async (ids: string[]) => ids.map((id) => ({ id, display_name: id, avatar: null, type: 'human' })))
  contactsServiceMock.getPendingRequests.mockResolvedValue([
    friendRequest({ message: '  Hello, it is me  ' }),
    friendRequest({ id: 'fr-sent', sender_id: authUser.id, receiver_id: 'someone-else' }),
  ])
  invitationsMock.mockResolvedValue([invitation()])
  const harness = await renderShell()
  try {
    await flushReact()
    expect(requestEntries()).toMatchObject([
      { key: 'friend-request:fr-1', title: 'sender-human', from: { id: 'sender-human', isAgent: false }, read: false },
      { key: 'group-invitation:inv-1', title: 'Inviter', from: { id: 'inviter-1', isAgent: false }, read: false },
    ])
    // The line says what is asked of me; the sender's note is read on 「新的请求」.
    expect(requestEntries().map(entry => entry.detail)).not.toContainEqual(expect.stringContaining('Hello'))
    expect(requestEntries()[1]!.detail).toContain('Invited group')
    expect(requestEntries()[1]!.detail).not.toContain('Come along')
    // The answered ones are read with them, once, at the start: ❌ a read of their own where 「新的请求」 opens.
    expect(contactsServiceMock.getDecidedRequests).toHaveBeenCalledOnce()
  } finally { harness.cleanup() }
})

it('a decided friend request is read from the request event itself, nobody opening 「新的请求」, and keeps the words it was born with', async () => {
  const created_at = new Date().toISOString()
  contactsServiceMock.getPendingRequests.mockResolvedValue([friendRequest({ created_at })])
  const harness = await renderShell()
  try {
    await flushReact()
    const born = requestEntries()[0]!
    expect(born).toMatchObject({ key: 'friend-request:fr-1', read: false })
    contactsServiceMock.getPendingRequests.mockResolvedValue([])
    contactsServiceMock.getDecidedRequests.mockResolvedValue([friendRequest({ status: 'accepted', created_at })])
    const relay = revisionHooks.get('friend_requests_changed')!
    await act(async () => { await relay([{ revision: '51', event: 'friend_requests_changed', payload: {} }]) })
    await flushReact()
    // A notice is born once and never rewritten: the decision only reads it (shuxue's append-only rule).
    expect(requestEntries()).toEqual([{ ...born, read: true, outcome: '已添加' }])
  } finally { harness.cleanup() }
})

it('join requests that cannot be read take nothing else out of the bell', async () => {
  readPeopleMock.mockImplementation(async (ids: string[]) => ids.map((id) => ({ id, display_name: id, avatar: null, type: 'human' })))
  contactsServiceMock.getPendingRequests.mockResolvedValue([friendRequest()])
  chatState.chats.push({ ...sharedGroupRow, my_role: 'admin' })
  managedRequests.mockRejectedValue(new Error('join requests unavailable'))
  const harness = await renderShell()
  try {
    await flushReact()
    expect(managedRequests).toHaveBeenCalled()
    expect(requestEntries().map(entry => entry.key)).toEqual(['friend-request:fr-1'])
  } finally { harness.cleanup() }
})

it('a join request read before a restart stays read while the group list is not read yet', async () => {
  const join = pendingJoin()
  const managed = { ...sharedGroupRow, my_role: 'admin' }
  chatState.chats.push(managed)
  managedRequests.mockResolvedValue([join])
  const first = await renderShell()
  try {
    await flushReact()
    await act(async () => { markEntryRead(`group-join-request:${join.id}`) })
    expect(unreadJoins()).toBe(0)
  } finally { first.cleanup() }

  // The next launch: the other requests answer before the group list does, so which groups I manage is not known yet.
  setNotificationAccount(null)
  queryClient.clear()
  chatState.chats.length = 0
  chatState.chatsRead = false
  contactsServiceMock.getPendingRequests.mockResolvedValue([])
  const second = await renderShell()
  try {
    await flushReact()
    chatState.chats.push(managed)
    chatState.chatsRead = true
    await second.render(createNode(ContactsProvider, { active: true }, createNode(ShellOnly)))
    await flushReact()
    expect(joinEntries()).toMatchObject([{ key: `group-join-request:${join.id}`, read: true }])
  } finally { second.cleanup() }
})
