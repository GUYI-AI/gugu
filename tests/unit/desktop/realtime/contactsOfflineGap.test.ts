// @vitest-environment jsdom
// D5 follow-up: the contacts lists the account log keeps (`fresh: Infinity`) are not read when the link comes back. What
// changed while offline reaches them through the log: back → the drain → the event → its list read again; a stretch
// too long to replay (or gone from the server) is a whole read, after which every consumer reads what it keeps again.
import { resetConnectionOwner } from '../../../support/connectionOwner'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'
import type { FriendRequest } from '@gugu/core/shared/types/contacts'

const { authUser, contactsServiceMock, identitiesById, coordinatorRef } = vi.hoisted(() => ({
  authUser: { id: 'user-1', email: 'user@example.test', nickname: 'User One' },
  identitiesById: {} as Record<string, unknown>,
  contactsServiceMock: {
    getContacts: vi.fn(), getContactGroups: vi.fn(), getReceivedRequests: vi.fn(), getSentRequests: vi.fn(),
  },
  coordinatorRef: { subscribe: null as null | ((...args: never[]) => () => void) },
}))

vi.mock('../../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ user: authUser, loading: false }) }))
vi.mock('../../../../apps/desktop/src/store/chatContext', () => {
  const subscribeAccountRevision = (...args: never[]) => coordinatorRef.subscribe!(...args)
  const store = () => ({
    refreshChats: vi.fn(), chats: [], rosterIds: {}, loadingChats: false, chatsLoadFailed: false,
    deleteChat: vi.fn(), patchChat: vi.fn(), identitiesById, profilesById: {}, getImRepository: async () => ({ putIdentities: async () => undefined }),
    subscribeAccountRevision,
  })
  return { useChatStore: store, useChatStoreReader: () => store, useStoreValueBy: <T>(read: (value: ReturnType<typeof store>) => T) => read(store()) }
})
vi.mock('../../../../apps/desktop/src/lib/imRepository', async (original) => ({ ...(await original<object>()), openedImRepository: async () => ({ putIdentities: async () => undefined }) }))
vi.mock('../../../../apps/desktop/src/lib/contacts', () => ({ contactsService: contactsServiceMock }))
vi.mock('../../../../apps/desktop/src/lib/groupInvitations', async (original) => ({ ...(await original<object>()), listGroupInvitations: async () => [] }))
vi.mock('../../../../apps/desktop/src/lib/groupJoinRequests', async (original) => ({ ...(await original<object>()), listManagedGroupJoinRequests: async () => [] }))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: {} }))
vi.mock('../../../../apps/desktop/src/lib/retiredAssistant', async (original) => ({ ...(await original<object>()),
  retiredAssistant: { fetch: async () => ({ agentId: null, provisionDeviceId: null }), refresh: async () => {} } }))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({ readRequiredDisplayIdentities: async () => [] }))

import { currentLink, noteOs, noteSocket, onBack, onLink } from '../../../../apps/desktop/src/lib/connection/connectionOwner'
import { followRendererSession, queryClient, readByLink } from '../../../../apps/desktop/src/lib/replica'
import { ACCOUNT_REVISION_CURSOR_KEY, type AccountRevisionPage } from '../../../../apps/desktop/src/lib/account/accountRevisionRuntime'
import { createAccountRevisionCoordinator } from '../../../../apps/desktop/src/lib/account/accountRevisionCoordinator'
import { openImRepository } from '../../../../apps/desktop/src/lib/imRepository'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { ContactsProvider } from '../../../../apps/desktop/src/store/contacts'
import { useContactsStore, type ContactsContextValue } from '../../../../apps/desktop/src/store/contactsContext'

let store: ContactsContextValue | null = null
function Capture() { store = useContactsStore(); return null }

const request: FriendRequest = { id: 'req-1', sender_id: 'stranger', receiver_id: authUser.id, status: 'pending', message: null, created_at: '2026-12-09T00:00:00Z' } as FriendRequest
let received: FriendRequest[] = []
let head = 0
/** Entries the server's log carries at given revisions; every other revision up to the head is a `friend_requests_changed`. */
let logged = new Map<number, { event: string; payload: unknown }>()
/** The first revision the server still holds; a cursor before it is a revision gap. */
let firstAvailable = 1
const syncSince = vi.fn(async (cursor: string, limit: number): Promise<AccountRevisionPage> => {
  if (Number(cursor) + 1 < firstAvailable) throw new Error(`revision gap after ${cursor}, first available ${firstAvailable}`)
  const first = Number(cursor) + 1
  const last = Math.min(head, first + limit - 1)
  return { operations: Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => ({ revision: String(first + i), ...(logged.get(first + i) ?? { event: 'friend_requests_changed', payload: null }) })), hasMore: last < head }
})
const allReads = () => ({
  relations: readsOf(contactsServiceMock.getContacts), groups: readsOf(contactsServiceMock.getContactGroups),
  received: readsOf(contactsServiceMock.getReceivedRequests), sent: readsOf(contactsServiceMock.getSentRequests),
})
const readsOf = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.length
const cleanups: Array<() => void> = []

beforeEach(() => {
  queryClient.clear()
  followRendererSession('SIGNED_IN', authUser.id)
  resetConnectionOwner()
  readByLink((set) => { set(currentLink()); return onLink(set) })
  for (const fn of Object.values(contactsServiceMock)) fn.mockReset()
  received = []
  head = 0
  firstAvailable = 1
  logged = new Map()
  syncSince.mockClear()
  contactsServiceMock.getContacts.mockResolvedValue([])
  contactsServiceMock.getContactGroups.mockResolvedValue([])
  contactsServiceMock.getReceivedRequests.mockImplementation(async () => received)
  contactsServiceMock.getSentRequests.mockResolvedValue([])
})
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

async function online(resnapshot: (repository: Awaited<ReturnType<typeof openImRepository>>) => Promise<void>) {
  const repository = await openImRepository(authUser.id, { adapter: createMemoryLocalSyncDb() })
  await repository.transaction(tx => tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: '0' }))
  const coordinator = createAccountRevisionCoordinator(repository.accountId, repository, {
    syncSince, subscribeWake: () => () => {}, resnapshot: () => resnapshot(repository),
  })
  coordinatorRef.subscribe = coordinator.subscribe as never
  // The app's start beat (store/accountStartBeat.ts): a return of the link resumes the drain.
  const stopBack = onBack(() => coordinator.resume())
  act(() => noteSocket('open'))
  coordinator.start()
  await coordinator.whenIdle()
  const harness = createReactHarness()
  await harness.render(createNode(ContactsProvider, { active: true }, createNode(Capture)))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  cleanups.push(() => { harness.cleanup(); stopBack(); coordinator.stop(); void repository.close() })
  return coordinator
}

async function offlineWhile(coordinator: { whenIdle: () => Promise<void> }, change: () => void) {
  act(() => noteOs(false))
  expect(currentLink()).toBe('down')
  change()
  act(() => { noteOs(true); noteSocket('open') })
  await act(async () => { await coordinator.whenIdle(); await coordinator.whenIdle(); await new Promise(resolve => setTimeout(resolve, 20)) })
}

it('a friend request sent while I was offline: back, the drain delivers its event, the requests are read once more and show it', async () => {
  const coordinator = await online(async () => { throw new Error('unexpected whole read') })
  expect(readsOf(contactsServiceMock.getReceivedRequests)).toBe(1)
  expect(store?.friendRequests).toEqual([])

  await offlineWhile(coordinator, () => { received = [request]; head = 1 })

  expect(syncSince).toHaveBeenCalledWith('0', expect.any(Number), expect.any(AbortSignal))
  expect(readsOf(contactsServiceMock.getReceivedRequests)).toBe(2)
  expect(store?.friendRequests.map(entry => entry.request.id)).toEqual(['req-1'])
})

it('offline past what the server keeps: the whole read has every contacts list read again, and the request shows', async () => {
  const far = 9010
  const coordinator = await online(async (repository) => {
    await repository.transaction(tx => tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: String(far) }))
  })
  const before = allReads()
  syncSince.mockClear()

  await offlineWhile(coordinator, () => { received = [request]; head = far; firstAvailable = 4000 })

  // The rows after my cursor are gone from the server (revision gap): one page asked, then the whole read.
  expect(syncSince.mock.calls.map(([cursor]) => cursor)).toEqual(['0', String(far)])
  expect(store?.friendRequests.map(entry => entry.request.id)).toEqual(['req-1'])
  // @@@contacts-one-consumer: one whole read reads each contacts list exactly once, the contact groups included.
  const after = allReads()
  expect({ relations: after.relations - before.relations, groups: after.groups - before.groups, received: after.received - before.received, sent: after.sent - before.sent })
    .toEqual({ relations: 1, groups: 1, received: 1, sent: 1 })
})

const work = { id: 'tag-work', name: 'Work', sort_order: 0, contactIds: ['friend-a'] }
const groupEntry = (group: { id: string; name: string; sort_order: number; contactIds: string[] } | null, id = group?.id ?? 'tag-work') =>
  ({ event: 'friendship_changed', payload: { change: 'contact_group', group_id: id, tombstone: group === null,
    group: group && { id: group.id, name: group.name, sort_order: group.sort_order, member_ids: group.contactIds } } })

it('a contact group change carries its value: the cell is written from it, and nothing is read', async () => {
  contactsServiceMock.getContactGroups.mockResolvedValue([work])
  const coordinator = await online(async () => { throw new Error('unexpected whole read') })
  expect(store?.groups).toEqual([work])
  const before = allReads()

  logged.set(1, groupEntry({ ...work, name: 'Work (renamed)', contactIds: ['friend-a', 'friend-b'] }))
  logged.set(2, groupEntry({ id: 'tag-new', name: 'New', sort_order: 0, contactIds: [] }))
  await offlineWhile(coordinator, () => { head = 2 })

  expect(store?.groups).toEqual([{ ...work, name: 'Work (renamed)', contactIds: ['friend-a', 'friend-b'] }, { id: 'tag-new', name: 'New', sort_order: 0, contactIds: [] }])
  expect(allReads(), 'the event wrote the cell: no list was read').toEqual(before)
})

it('a contact group tombstone takes the group out, and nothing is read', async () => {
  contactsServiceMock.getContactGroups.mockResolvedValue([work, { id: 'tag-home', name: 'Home', sort_order: 1, contactIds: [] }])
  const coordinator = await online(async () => { throw new Error('unexpected whole read') })
  const before = allReads()

  logged.set(1, groupEntry(null, 'tag-work'))
  await offlineWhile(coordinator, () => { head = 1 })

  expect(store?.groups.map(group => group.id)).toEqual(['tag-home'])
  expect(allReads()).toEqual(before)
})

// @@@line-carries — my alias for a friend I share only a group with (no direct conversation): the conversation list has no
// row of theirs to carry it; the contacts domain holds it, written from the event (the @ mention list reads it there).
it('an alias for a friend I have no conversation with is written from its event into my contacts, and nothing is read', async () => {
  contactsServiceMock.getContacts.mockResolvedValue([{ id: 'friend-g', display_name: 'Gina', type: 'human', alias: null }])
  identitiesById['friend-g'] = { id: 'friend-g', display_name: 'Gina', avatar: null, type: 'human' }
  const coordinator = await online(async () => { throw new Error('unexpected whole read') })
  expect(store?.contacts.find(contact => contact.id === 'friend-g')?.alias).toBeNull()
  const before = allReads()

  logged.set(1, { event: 'friendship_changed', payload: { change: 'alias', contact_user_id: 'friend-g', alias: 'G from the team' } })
  await offlineWhile(coordinator, () => { head = 1 })

  expect(store?.contacts.find(contact => contact.id === 'friend-g')?.alias).toBe('G from the team')
  expect(allReads()).toEqual(before)
})
