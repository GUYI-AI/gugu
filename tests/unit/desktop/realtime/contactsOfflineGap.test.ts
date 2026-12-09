// @vitest-environment jsdom
// D5 follow-up: the contacts lists the account log keeps (`fresh: Infinity`) are not read when the link comes back. What
// changed while offline reaches them through the log: back → the drain → the event → its list read again; a stretch
// too long to replay (or gone from the server) is a whole read, after which every consumer reads what it keeps again.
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
    deleteChat: vi.fn(), patchChat: vi.fn(), identitiesById, getImRepository: async () => ({ putIdentities: async () => undefined }),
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

import { currentLink, noteOs, noteSocket, onBack, onLink, _resetConnectionOwnerForTesting } from '../../../../apps/desktop/src/lib/connection/connectionOwner'
import { followRendererSession, queryClient, readByLink } from '../../../../apps/desktop/src/lib/replica'
import { ACCOUNT_REVISION_CURSOR_KEY, RESNAPSHOT_AFTER_ROWS, type AccountRevisionPage } from '../../../../apps/desktop/src/lib/account/accountRevisionRuntime'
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
/** The server's log: one `friend_requests_changed` at each revision up to the head. */
const syncSince = vi.fn(async (cursor: string, limit: number): Promise<AccountRevisionPage> => {
  const first = Number(cursor) + 1
  const last = Math.min(head, first + limit - 1)
  return { operations: Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => ({ revision: String(first + i), event: 'friend_requests_changed', payload: null })), hasMore: last < head }
})
const readsOf = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.length
const cleanups: Array<() => void> = []

beforeEach(() => {
  queryClient.clear()
  followRendererSession('SIGNED_IN', authUser.id)
  _resetConnectionOwnerForTesting()
  readByLink((set) => { set(currentLink()); return onLink(set) })
  for (const fn of Object.values(contactsServiceMock)) fn.mockReset()
  received = []
  head = 0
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
    syncSince, head: async () => String(head), subscribeWake: () => () => {}, resnapshot: () => resnapshot(repository),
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

it('offline too long to replay: the whole read has every contacts list read again, and the request shows', async () => {
  const far = RESNAPSHOT_AFTER_ROWS + 10
  const coordinator = await online(async (repository) => {
    await repository.transaction(tx => tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: String(far) }))
  })
  const before = { relations: readsOf(contactsServiceMock.getContacts), requests: readsOf(contactsServiceMock.getReceivedRequests) }

  await offlineWhile(coordinator, () => { received = [request]; head = far })

  expect(syncSince).not.toHaveBeenCalled() // past the bound: no page is replayed
  expect(readsOf(contactsServiceMock.getContacts)).toBeGreaterThan(before.relations)
  expect(readsOf(contactsServiceMock.getReceivedRequests)).toBeGreaterThan(before.requests)
  expect(store?.friendRequests.map(entry => entry.request.id)).toEqual(['req-1'])
  // Residue (named): each consumer's resync reads its lists, and three of the four read both of these, so a whole read
  // costs three reads of each instead of one.
  expect(readsOf(contactsServiceMock.getContacts) - before.relations).toBe(3)
  expect(readsOf(contactsServiceMock.getReceivedRequests) - before.requests).toBe(3)
})
