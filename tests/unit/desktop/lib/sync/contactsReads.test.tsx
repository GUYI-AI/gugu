// @vitest-environment jsdom
import { act, useEffect, useState, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { freshLink } from '../../../../support/freshLink'
import { chatStore, createReactHarness, renderWithAppProviders } from '../../../../support/testHarness'
import { asked, backend, counts, goOffline, goOnline, logs, resetBackend, startAccount, wait } from './account'

/**
 * @@@contacts-read-on-show over the document's real connection: what a start, a return and an event read of the contacts
 * domain, with nothing of it on screen and after a list of contacts was shown.
 */
vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('./account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/lib/archiveOwnedAgent', () => ({}))
vi.mock('../../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/readWriter')>(), writeRead: (await import('./account')).writeRead,
}))
const answers = vi.hoisted(() => ({ of: <T,>(_name: string, _value: () => T): (() => Promise<T>) => { throw new Error('not yet') } }))
const person = (id: string, type: 'human' | 'agent') => ({ id, type, display_name: id, avatar: null, owner_user_id: type === 'agent' ? 'me' : null })
vi.mock('../../../../../apps/desktop/src/lib/contacts', () => ({ contactsService: {
  getFriendIds: () => answers.of('friend ids', () => ['ann'])(), getContactAliases: () => answers.of('aliases', () => ({ ann: 'Annie' }))(),
  getContactGroups: () => answers.of('contact groups', () => [])(), getPendingRequests: () => answers.of('pending requests', () => [])(),
  getDecidedRequests: () => answers.of('decided requests', () => [])(),
} }))
vi.mock('../../../../../apps/desktop/src/lib/groupInvitations', async (original) => ({ ...await original<object>(), listGroupInvitations: () => answers.of('invitations', () => [])() }))
vi.mock('../../../../../apps/desktop/src/lib/groupJoinRequests', async (original) => ({ ...await original<object>(), listManagedGroupJoinRequests: () => answers.of('join requests', () => [])() }))
vi.mock('../../../../../apps/desktop/src/lib/identityReadAdapter', async (original) => ({ ...await original<object>(), readOwnedDisplayIdentities: () => answers.of('my agents', () => [person('bot', 'agent')])() }))
vi.mock('../../../../../apps/desktop/src/lib/chat', () => ({ chatService: { listDevices: () => answers.of('devices', () => [])() } }))
vi.mock('../../../../../apps/desktop/src/lib/cloudComputerClient', () => ({ rendererCloudComputerClient: () => ({ state: () => answers.of('cloud computer', () => ({ state: 'none', deviceId: null }))() }) }))
await import('../../../../../apps/desktop/src/store/devicesRead') // loaded at its first use

const { provideImRepositoryOpener, imSelectors } = await import('../../../../../apps/desktop/src/lib/imRepository')
const { link } = await import('../../../../../apps/desktop/src/lib/connection/link')
const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { createMemoryLocalSyncDb } = await import('../../../../../apps/desktop/src/lib/localSyncDb')
const { followConnection } = await import('../../../../../apps/desktop/src/lib/connection')
const { queryClient, useReplica } = await import('../../../../../apps/desktop/src/lib/replica')
const { contactAliases, contactGroups } = await import('../../../../../apps/desktop/src/lib/contactsReplicas')
const { ChatStoreProvider } = await import('../../../../../apps/desktop/src/store/chatContext')
const { ContactsProvider } = await import('../../../../../apps/desktop/src/store/contacts')
const { DevicesProvider } = await import('../../../../../apps/desktop/src/store/devices')
const { useContactsStore } = await import('../../../../../apps/desktop/src/store/contactsContext')
const { useReadContacts } = await import('../../../../../apps/desktop/src/hooks/useReadContacts')

/** A request of the contacts domain, as the product's: it tells the link, and none is answered without a network. */
answers.of = (name, value) => async () => {
  asked.push({ name, ids: null })
  const reached = link.request()
  if (backend.offline) { reached('failed'); throw new Error('Failed to fetch') }
  reached('served')
  return value()
}
/** Requests since the last time, without the conversations' own. */
const contactReads = () => { const { my_list: _list, sync_since: _log, ...rest } = counts(); return rest }
/** What the account's two standing readers (ContactsProvider, DevicesProvider) read, each time they read. */
const STANDING = { 'pending requests': 1, 'decided requests': 1, invitations: 1, devices: 1, 'cloud computer': 1 }
const MANAGED = { ...STANDING, 'join requests': 1 }

let account: Awaited<ReturnType<typeof startAccount>>
let harness: ReturnType<typeof createReactHarness>
let said: string[] = []
let withdraw = () => {}
function Picker() { useReadContacts(); const { contacts, contactsStatus } = useContactsStore(); said.push(`${contactsStatus}:${contacts.map(contact => contact.display_name).join()}`); return null }
/** The chat store as the product's, as far as these two providers use it: whom the repository holds, as it changes. */
function Chats({ groups, children }: { groups: unknown[]; children: ReactNode }) {
  const [held, setHeld] = useState(() => imSelectors.identitiesById(account.repository.snapshot()))
  useEffect(() => account.repository.subscribe(imSelectors.identitiesById, setHeld), [])
  return <ChatStoreProvider value={chatStore({ chats: groups as never, loadingChats: false, getImRepository: (async () => account.repository) as never,
    subscribeAccountRevision: account.listeners.subscribe as never, identitiesById: { ann: person('ann', 'human'), bot: person('bot', 'agent'), ...held } as never, profilesById: {} })}>{children}</ChatStoreProvider>
}
const show = (what: 'nothing' | 'contacts', groups: unknown[] = []) => renderWithAppProviders(harness,
  <Chats groups={groups}><ContactsProvider><DevicesProvider>{what === 'contacts' ? <Picker /> : null}</DevicesProvider></ContactsProvider></Chats>, { auth: { id: 'me' } })
/** The first whole list answers, and with it where the log stands. */
const listAnswers = (): void => { const { held } = backend; backend.held = null; for (const answer of held!) answer() }
const settled = (ms: number) => act(async () => { await wait(ms) })

beforeEach(async () => {
  resetBackend(); freshLink(); said = []
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  followConnection()
  backend.server.add('g1', 'group')
  harness = createReactHarness()
  backend.held = []
  account = await startAccount(createMemoryLocalSyncDb())
  withdraw = provideImRepositoryOpener('me', { open: async () => account.repository } as never)
})
afterEach(async () => { harness.cleanup(); withdraw(); await account.stop(); queryClient.clear(); await wait(2_000); vi.useRealTimers() })

it('a start: each standing reader once as it is first drawn and once when the log says where it stands; no contact', async () => {
  await show('nothing')
  await settled(2_000)
  expect(contactReads()).toEqual(STANDING)
  listAnswers()
  await settled(10_000)
  expect(contactReads()).toEqual(STANDING)
})

it('the same with a group I manage: the requests to join it too; a return with nothing said reads none of them', async () => {
  const mine = [{ id: 'g1', kind: 'group', name: 'g1', status: 'active', my_role: 'owner', members: [] }]
  await show('nothing', mine)
  await settled(2_000)
  expect(contactReads()).toEqual(MANAGED)
  listAnswers()
  await settled(10_000)
  expect(contactReads()).toEqual(MANAGED)
  goOffline()
  await settled(60_000)
  goOnline()
  await settled(60_000)
  expect(contactReads()).toEqual({})
})

it('a return: the log says what changed meanwhile, so a request said then reads the requests once, and nothing else is read', async () => {
  await show('nothing')
  listAnswers()
  await settled(10_000)
  counts()
  goOffline()
  await settled(60_000)
  expect(contactReads()).toEqual({})
  backend.logged.push({ event: 'friend_requests_changed', payload: {} }); backend.log += 1
  goOnline()
  await settled(60_000)
  expect(contactReads()).toEqual({ 'pending requests': 1, 'decided requests': 1, invitations: 1 }) // the inbox of new requests: all its lists
})

it('a list of contacts: said to be loading until it is read, held for the run, and on a return with nothing said read by nobody', async () => {
  await show('nothing')
  listAnswers()
  await settled(10_000)
  counts()
  await show('contacts')
  expect(said[0]).toBe('loading:')
  await settled(5_000)
  expect(said.at(-1)).toBe('ready:ann,bot')
  expect(said).not.toContain('ready:')
  expect(contactReads()).toEqual({ 'friend ids': 1, users: 1, 'my agents': 1, aliases: 1 })
  await show('nothing')
  await show('contacts')
  await settled(5_000)
  expect(contactReads()).toEqual({})
  await show('nothing')
  goOffline()
  await settled(60_000)
  goOnline()
  await settled(60_000)
  expect(contactReads()).toEqual({})
})

it('renamed while no list of contacts is shown: opened again it is read by nobody, and the name is the new one', async () => {
  backend.myAgents.add('bot')
  await show('contacts')
  listAnswers()
  await settled(10_000)
  await show('nothing')
  counts(); asked.length = 0
  backend.people.set('bot', 'renamed')
  await act(async () => { logs('agent_changed', { agent_user_id: 'bot' }); await wait(5_000) })
  expect(asked.filter(({ name }) => name === 'users').map(({ ids }) => ids)).toEqual([['bot']])
  expect(contactReads()).toEqual({ users: 1 })
  await show('contacts')
  await settled(5_000)
  expect(said.at(-1)).toBe('ready:ann,renamed')
  expect(contactReads()).toEqual({})
})

it('an agent changed: that one alone by its id, a new one of mine joins the list; removed: nothing is read and it leaves', async () => {
  backend.myAgents.add('bot').add('new-bot')
  await show('contacts')
  listAnswers()
  await settled(10_000)
  counts(); asked.length = 0
  await act(async () => { logs('agent_changed', { agent_user_id: 'bot' }); logs('agent_changed', { agent_user_id: 'new-bot' }); await wait(5_000) })
  expect(asked.filter(({ name }) => name === 'users').flatMap(({ ids }) => ids).sort()).toEqual(['bot', 'new-bot'])
  expect(contactReads()).toEqual({ users: expect.any(Number) as number })
  await show('contacts')
  expect(said.at(-1)).toBe('ready:ann,bot,new-bot')
  await act(async () => { logs('agent_changed', { agent_user_id: 'bot', removed_at: '2026-12-11T00:00:00Z' }); await wait(5_000) })
  expect(contactReads()).toEqual({})
  expect(said.at(-1)).toBe('ready:ann,new-bot')
})

it('a group of contacts renamed, made and removed, and a name of mine for somebody: each written from its event, and no list read', async () => {
  const label = (id: string, name: string, member_ids: string[] = []) => ({ change: 'contact_group', group_id: id, group: { id, name, sort_order: 0, member_ids } })
  const drawn = (): string[] => contactGroups.peekValue()!.map(({ id, name, contactIds }) => `${id}:${name}:${contactIds.join('+')}`)
  function Labels() { useReplica(contactGroups, []); useReplica(contactAliases, []); return null }
  await renderWithAppProviders(harness, <Chats groups={[]}><ContactsProvider><DevicesProvider><Labels /></DevicesProvider></ContactsProvider></Chats>, { auth: { id: 'me' } })
  listAnswers()
  await settled(10_000)
  await act(async () => { logs('friendship_changed', label('work', 'Work', ['ann'])); await wait(5_000) })
  expect(drawn()).toEqual(['work:Work:ann'])
  counts()
  await act(async () => {
    logs('friendship_changed', label('work', 'Job', ['ann', 'bob'])); logs('friendship_changed', label('home', 'Home'))
    logs('friendship_changed', { change: 'alias', contact_user_id: 'bob', alias: 'Bee' })
    await wait(5_000)
  })
  expect(drawn()).toEqual(['work:Job:ann+bob', 'home:Home:'])
  expect(contactAliases.peekValue()).toEqual({ ann: 'Annie', bob: 'Bee' })
  expect(contactReads()).toEqual({})
  await act(async () => { logs('friendship_changed', { change: 'contact_group', group_id: 'work', group: null, tombstone: true }); await wait(5_000) })
  expect(drawn()).toEqual(['home:Home:'])
  expect(contactReads()).toEqual({})
})
