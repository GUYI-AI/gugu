// @vitest-environment jsdom
// @@@profile-read-on-show — nobody tells me when somebody else's agent becomes public or moves to another machine, or when
// a stranger who asked to add me changes name. Each surface that shows them reads them as it opens, in one read: the store
// holds what was read before, the server answers what is so now, and the surface shows the server's.
import { act, useSyncExternalStore, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const server = vi.hoisted(() => ({ people: new Map<string, { id: string }>(), reads: [] as Array<{ ids: string[]; reader: string }>, slow: null as Promise<void> | null }))
const read = vi.hoisted(() => async (ids: readonly string[], reader: string) => {
  server.reads.push({ ids: [...ids], reader })
  const answer = ids.flatMap((id) => server.people.get(id) ?? [])
  await server.slow
  return answer
})
vi.mock('@/lib/identityReadAdapter', async (original) => ({ ...(await original<object>()), readDisplayIdentities: read, readRequiredDisplayIdentities: read }))
const service = vi.hoisted(() => ({
  getContacts: vi.fn(async () => []), getContactGroups: vi.fn(async () => []), getSentRequests: vi.fn(async (): Promise<unknown[]> => []),
  getReceivedRequests: vi.fn(async () => [{ id: 'r1', sender_id: 'stranger', receiver_id: 'me', message: null, status: 'pending', created_at: '2026-12-01T00:00:00Z' }]),
}))
vi.mock('@/lib/contacts', () => ({ contactsService: service }))
const joinRequests = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []))
vi.mock('@/lib/groupInvitations', async (original) => ({ ...(await original<object>()), listGroupInvitations: async () => [] }))
vi.mock('@/lib/groupJoinRequests', async (original) => ({ ...(await original<object>()), listManagedGroupJoinRequests: joinRequests }))
vi.mock('@/lib/retiredAssistant', async (original) => ({ ...(await original<object>()),
  retiredAssistant: { fetch: async () => ({ agentId: null, provisionDeviceId: null }), refresh: async () => {} } }))
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => true }))
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))

import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'
import { queryClient } from '@/lib/replica'
import { identityFromRow, type DisplayIdentity } from '@/lib/displayIdentity'
import { imSelectors, openImRepository, provideImRepositoryOpener, type AccountImRepository } from '@/lib/imRepository'
import { createMemoryLocalSyncDb } from '@/lib/localSyncDb'
import { ChatStoreProvider, useChatStore } from '@/store/chatContext'
import { ContactsProvider } from '@/store/contacts'
import { completeWindowIdentities, subscribeIdentities } from '@/lib/messages/chatMessageWindowPublication'
import { readPeopleInto } from '@/lib/account/readPeopleInto'
import { _resetConnectionOwnerForTesting, noteForeground, noteReturn, noteSocket } from '@/lib/connection/connectionOwner'
import { readIdentityDirectoryBridge } from '@/lib/identityDirectoryBridge'
import { MemberProfilePopover } from '@/components/MemberProfilePopover'
import { MemberListPanel } from '@/components/chat/MemberListPanel'
import { NewFriendsPanel } from '@/components/NewFriendsPanel'
import { AddFriendSearch } from '@/components/AddFriendSearch'
import { PhonePartnersPage } from '@/mobile/partners/PhonePartnersPage'

let harness: ReturnType<typeof createReactHarness>
let repository: AccountImRepository
let withdraw: () => void
beforeEach(async () => {
  queryClient.clear()
  server.people.clear()
  server.reads.length = 0
  server.slow = null
  repository = await openImRepository('me', { adapter: createMemoryLocalSyncDb() })
  withdraw = provideImRepositoryOpener('me', { open: async () => repository, now: () => repository })
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); withdraw(); repository.close(); _resetConnectionOwnerForTesting() })

/** The chat store as the product feeds it: the two cells are the repository's, and a write to it is drawn. */
function Store({ children }: { children: ReactNode }) {
  const store = useChatStore()
  const snapshot = useSyncExternalStore((changed) => {
    const stops = [repository.subscribe(imSelectors.identitiesById, changed), repository.subscribe(imSelectors.profilesById, changed)]
    return () => { for (const stop of stops) stop() }
  }, () => repository.snapshot())
  return <ChatStoreProvider value={{ ...store, identitiesById: imSelectors.identitiesById(snapshot), profilesById: imSelectors.profilesById(snapshot) }}>
    <ContactsProvider active>{children}</ContactsProvider>
  </ChatStoreProvider>
}
const draw = (node: ReactNode, people: readonly string[] = []) => renderWithAppProviders(harness, <Store>{node}</Store>, { auth: { id: 'me' }, chat: {
  chats: people.length ? [chat({ id: 'g', kind: 'group', name: 'Group' })] : [], rosterIds: people.length ? { g: ['me', ...people] } : {},
  getImRepository: async () => repository, refreshChats: vi.fn(async () => undefined) as never } })
const agent = (id: string, profile: Partial<DisplayIdentity> = {}) => displayIdentity(id, { type: 'agent', display_name: id, owner_user_id: 'someone', ...profile })
const readsOf = (reader: string) => server.reads.filter((one) => one.reader === reader).map((one) => [...one.ids].sort())
const text = () => document.body.textContent ?? ''
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })

it('the phone\'s partners page: other people\'s agents are read in one read each time it opens, held or not', async () => {
  // One was read before it became public; the other came with a roster and was never read.
  await repository.putIdentities([agent('held', { agent_public: false }), identityFromRow(agent('unread'))])
  for (const id of ['held', 'unread']) server.people.set(id, agent(id, { agent_public: true }))
  const page = (active: boolean) => <PhonePartnersPage user={{ id: 'me', email: '', nickname: 'Me' } as never} active={active} onOpenMe={() => {}} onPushedChange={() => {}} />
  const shared = () => [...document.querySelectorAll<HTMLElement>('[data-testid="phone-partners-group-agent"]')].filter((row) => row.textContent?.includes('已分享')).map((row) => row.dataset.contactId).sort()
  await draw(page(false), ['held', 'unread'])
  await settle()
  expect(readsOf('partners')).toEqual([])
  expect(shared()).toEqual([])
  await draw(page(true), ['held', 'unread'])
  await waitForCondition(() => shared().length === 2, 'both are drawn as shared')
  await settle()
  expect(readsOf('partners')).toEqual([['held', 'unread']])
  // Away and back is another opening: what changed meanwhile is read.
  await draw(page(false), ['held', 'unread'])
  server.people.set('held', agent('held', { agent_public: false }))
  await draw(page(true), ['held', 'unread'])
  await waitForCondition(() => shared().length === 1, 'the one made private is no longer drawn as shared')
  expect(readsOf('partners')).toEqual([['held', 'unread'], ['held', 'unread']])
})

it('the profile card: the person is read when it opens, though a profile of theirs is held', async () => {
  await repository.putIdentities([displayIdentity('peer', { bio: 'old bio' })])
  server.people.set('peer', displayIdentity('peer', { bio: 'new bio' }))
  await draw(<MemberProfilePopover profile={{ member: { id: 'peer', displayName: 'peer', avatar: null, email: null, type: 'human', role: 'member' } as never }} onClose={() => {}} />)
  await waitForCondition(() => text().includes('new bio'), 'the card shows the bio as it is now')
  expect(text()).not.toContain('old bio')
  expect(readsOf('profile-card')).toEqual([['peer']])
})

const card = (id: string, bio: string | null = null) => <MemberProfilePopover profile={{ member: { id, displayName: id, avatar: null, email: null, type: 'human', role: 'member', bio } as never }} onClose={() => {}} />

it('the profile card: a bio the server says is empty is no bio, whatever was held or handed to the card', async () => {
  await repository.putIdentities([displayIdentity('peer', { bio: 'old bio' })])
  server.people.set('peer', displayIdentity('peer', { bio: null }))
  await draw(card('peer', 'old bio'))
  await waitForCondition(() => imSelectors.profilesById(repository.snapshot()).peer?.bio === null, 'the read is stored')
  await settle()
  expect(text()).toContain('peer')
  expect(text()).not.toContain('old bio')
})

it('the profile card: a profile saved here while its read is under way is not taken back by that read', async () => {
  // Held by name only, as a roster brings them.
  await repository.putIdentities([identityFromRow(displayIdentity('peer', { display_name: 'Name before' }))])
  server.people.set('peer', displayIdentity('peer', { bio: 'before', display_name: 'Name before' }))
  let answer!: () => void
  server.slow = new Promise((resolve) => { answer = resolve })
  await draw(card('peer'))
  await waitForCondition(() => server.reads.some((one) => one.reader === 'profile-card'), 'the card asked')
  await act(() => repository.putIdentities([displayIdentity('peer', { bio: 'saved meanwhile', display_name: 'Name saved' })]))
  await act(async () => answer())
  await settle()
  expect(text()).toContain('saved meanwhile')
  expect(text()).toContain('Name saved')
  expect(imSelectors.profilesById(repository.snapshot()).peer?.bio).toBe('saved meanwhile')
})

it('the profile card left open: coming back to somebody shown before reads them again', async () => {
  for (const id of ['a', 'b']) server.people.set(id, displayIdentity(id, { bio: `first bio of ${id}` }))
  await draw(card('a'))
  await waitForCondition(() => text().includes('first bio of a'), 'the first person is shown')
  await draw(card('b'))
  await waitForCondition(() => text().includes('first bio of b'), 'the second person is shown')
  server.people.set('a', displayIdentity('a', { bio: 'changed bio of a' }))
  await draw(card('a'))
  await waitForCondition(() => text().includes('changed bio of a'), 'the first person is shown as they are now')
  expect(readsOf('profile-card')).toEqual([['a'], ['b'], ['a']])
})

it('a read of several on show: only the person saved meanwhile keeps what was saved, the others get the answer', async () => {
  await repository.putIdentities([agent('saved', { agent_public: false }), agent('other', { agent_public: false }), agent('renamed', { agent_public: false })])
  for (const id of ['saved', 'other']) server.people.set(id, agent(id, { agent_public: false, bio: 'answered' }))
  server.people.set('renamed', agent('renamed', { agent_public: true }))
  let answer!: () => void
  server.slow = new Promise((resolve) => { answer = resolve })
  await draw(<PhonePartnersPage user={{ id: 'me', email: '', nickname: 'Me' } as never} active onOpenMe={() => {}} onPushedChange={() => {}} />, ['saved', 'other', 'renamed'])
  await waitForCondition(() => readsOf('partners').length === 1, 'the page asked')
  // One whole profile saved; one only renamed, as a list read brings it: the profile the page asked for is still wanted.
  await act(() => repository.putIdentities([agent('saved', { agent_public: true, bio: 'saved' }), identityFromRow(agent('renamed', { display_name: 'New name' }))]))
  await act(async () => answer())
  await settle()
  const { saved, other, renamed } = imSelectors.profilesById(repository.snapshot())
  expect([saved?.agent_public, saved?.bio, other?.bio, renamed?.agent_public]).toEqual([true, 'saved', 'answered', true])
  expect(imSelectors.identitiesById(repository.snapshot()).renamed?.display_name).toBe('New name')
})

it('a save still waiting to be written when the read answers is kept: the read compares inside its own write, not before it', async () => {
  const bio = () => imSelectors.profilesById(repository.snapshot()).peer?.bio
  await repository.putIdentities([displayIdentity('peer', { bio: 'before' })])
  server.people.set('peer', displayIdentity('peer', { bio: 'answered' }))
  let answer!: () => void, finishEarlierWrite!: () => void
  server.slow = new Promise((resolve) => { answer = resolve })
  const read = readPeopleInto(repository, ['peer'], 'order')
  const earlierWrite = repository.transaction(() => new Promise<void>((resolve) => { finishEarlierWrite = resolve }))
  const save = repository.putIdentities([displayIdentity('peer', { bio: 'saved' })])
  answer()
  await settle()
  // The read has answered; the save is in line before its write, and the store still holds what the read started from.
  expect(bio()).toBe('before')
  finishEarlierWrite()
  await Promise.all([earlierWrite, save, read])
  expect(bio()).toBe('saved')
})

it('known behaviour: of two reads of one person under way at once, an older answer that lands first keeps the newer one out until the next read', async () => {
  const bio = () => imSelectors.profilesById(repository.snapshot()).peer?.bio
  const asked = (now: string) => {
    server.people.set('peer', displayIdentity('peer', { bio: now }))
    let answer!: () => void
    server.slow = new Promise((resolve) => { answer = resolve })
    const stored = readPeopleInto(repository, ['peer'], 'order')
    return async () => { answer(); await stored }
  }
  await repository.putIdentities([displayIdentity('peer', { bio: 'oldest' })])
  const older = asked('middle'), newer = asked('newest')
  await older()
  await newer()
  expect(bio()).toBe('middle')
  await asked('newest')()
  expect(bio()).toBe('newest')
})

it('old messages of an archived agent of mine: its machine is read with the window, in one read; somebody else\'s agent is not', async () => {
  const archived = (id: string) => agent(id, { owner_user_id: 'me', device_id: 'my-phone', session_archived_at: '2026-12-01T00:00:00Z' })
  await repository.putIdentities([identityFromRow(archived('old-1')), identityFromRow(archived('old-2')), identityFromRow(agent('theirs'))])
  for (const id of ['old-1', 'old-2']) server.people.set(id, archived(id))
  const said = ['old-1', 'theirs', 'old-2'].map((sender_user_id, index) => message({ id: `m${index}`, chat_id: 'g', sender_user_id }))
  await completeWindowIdentities(repository, 'g', said, null)
  expect(['old-1', 'old-2'].map((id) => imSelectors.profilesById(repository.snapshot())[id]?.device_id)).toEqual(['my-phone', 'my-phone'])
  await completeWindowIdentities(repository, 'g', said, null)
  expect(readsOf('message-window')).toEqual([['old-1', 'old-2']])
})

it('the session pages\' directory: someone held by name only is read when their profile is asked for', async () => {
  const bridge = () => readIdentityDirectoryBridge()!
  await repository.putIdentities([identityFromRow(agent('named'))])
  server.people.set('named', agent('named', { session_archived_at: '2026-12-01T00:00:00Z' }))
  const stop = subscribeIdentities(repository, () => {}, () => {})
  expect(bridge().getProfiles()?.named).toBeUndefined()
  bridge().ensure(['named'])
  await waitForCondition(() => bridge().getProfiles()?.named?.session_archived_at === '2026-12-01T00:00:00Z', 'the profile reached the directory')
  bridge().ensure(['named'])
  await settle()
  expect(readsOf('message-window')).toEqual([['named']])
  stop()
})

it('the member panel: other people\'s agents are read in one read, and one that moved to the cloud says so', async () => {
  const mine = agent('mine', { owner_user_id: 'me', device_id: 'mac' })
  await repository.putIdentities([agent('moved', { device_id: 'their-mac' }), identityFromRow(agent('unread')), mine])
  server.people.set('moved', agent('moved', { device_id: 'cloud:1' }))
  server.people.set('unread', agent('unread', { device_id: 'their-mac' }))
  const seat = (id: string) => ({ id, role: 'member', type: 'agent', account_status: 'active', client: null, model_source: null, tools: [], permission_scope: null,
    current_task_id: null, current_task_title: null, last_action: null, last_active_at: null, listen_mode: 'passive' })
  const snapshot = { humans: [], agents: ['moved', 'unread', 'mine'].map(seat) } as never
  await draw(<MemberListPanel chatId="g" chatKind="group" snapshot={snapshot} head={(title, actions) => <>{title}{actions}</>} settingsState={{ settings: null, error: null, reload: () => {} } as never} error={null} onReload={async () => {}} />, ['moved', 'unread', 'mine'])
  await waitForCondition(() => text().includes('咕咕云'), 'the agent that moved is said to be in the cloud')
  await settle()
  expect(readsOf('member-panel')).toEqual([['moved', 'unread']])
})

it('「new requests」: the requests and the people in them are read once as it opens', async () => {
  server.people.set('stranger', displayIdentity('stranger', { display_name: 'Old name' }))
  server.people.set('me', displayIdentity('me'))
  server.people.set('joiner', displayIdentity('joiner', { display_name: 'Old joiner' }))
  joinRequests.mockResolvedValue([{ id: 'j1', chat_id: 'g', requester_user_id: 'joiner', requester_type: 'human', requested_by_user_id: null, message: null, status: 'pending', created_at: '2026-12-01T00:00:00Z', group: { id: 'g', name: 'Group', avatar_url: null } }])
  await draw(null)
  await waitForCondition(() => imSelectors.identitiesById(repository.snapshot()).stranger?.display_name === 'Old name', 'the start read the request')
  await settle()
  server.people.set('stranger', displayIdentity('stranger', { display_name: 'New name' }))
  server.people.set('joiner', displayIdentity('joiner', { display_name: 'New joiner' }))
  const before = [service.getReceivedRequests, service.getSentRequests, joinRequests].map((call) => call.mock.calls.length)
  await draw(<NewFriendsPanel onBack={() => {}} />)
  await waitForCondition(() => text().includes('New name') && text().includes('New joiner'), 'both requests are shown under the name the person has now')
  await settle()
  expect(text()).not.toContain('Old ')
  expect([service.getReceivedRequests, service.getSentRequests, joinRequests].map((call, index) => call.mock.calls.length - before[index]!)).toEqual([1, 1, 1])
  joinRequests.mockResolvedValue([])
})

it('「add a friend」: whoever has not answered my request is read once as the page opens', async () => {
  service.getSentRequests.mockResolvedValue([{ id: 'r2', sender_id: 'me', receiver_id: 'asked', message: null, status: 'pending', created_at: '2026-12-01T00:00:00Z' }])
  try {
    server.people.set('asked', displayIdentity('asked', { display_name: 'Old name' }))
    await draw(null)
    await waitForCondition(() => imSelectors.identitiesById(repository.snapshot()).asked?.display_name === 'Old name', 'the start read the request')
    await settle()
    server.people.set('asked', displayIdentity('asked', { display_name: 'New name' }))
    server.reads.length = 0
    await draw(<AddFriendSearch />)
    await waitForCondition(() => text().includes('New name'), 'the request is shown under the name the person has now')
    await settle()
    expect(text()).not.toContain('Old name')
    expect(readsOf('sent-requests')).toEqual([['asked']])
  } finally { service.getSentRequests.mockResolvedValue([]) }
})

const linkLost = () => act(async () => noteSocket('close'))
const linkUp = () => act(async () => noteSocket('open'))
const openPartners = async (ids: readonly string[]) => {
  await repository.putIdentities(ids.map((id) => agent(id, { agent_public: false })))
  for (const id of ids) server.people.set(id, agent(id, { agent_public: false }))
  await linkUp()
  await draw(<PhonePartnersPage user={{ id: 'me', email: '', nickname: 'Me' } as never} active onOpenMe={() => {}} onPushedChange={() => {}} />, ids)
  await waitForCondition(() => readsOf('partners').length === 1, 'the page asked as it opened')
  await settle()
}

it('the phone\'s partners page left open: an agent made public while the link was lost is drawn as shared once it is up', async () => {
  await openPartners(['theirs'])
  expect(text()).not.toContain('已分享')
  await linkLost()
  server.people.set('theirs', agent('theirs', { agent_public: true }))
  await settle()
  expect(readsOf('partners')).toEqual([['theirs']])
  await linkUp()
  await waitForCondition(() => text().includes('已分享'), 'it is drawn as shared')
  await settle()
  expect(readsOf('partners')).toEqual([['theirs'], ['theirs']])
})

it('the profile card left open: what changed while the link was lost is shown once it is up', async () => {
  server.people.set('peer', displayIdentity('peer', { bio: 'old bio' }))
  await linkUp()
  await draw(card('peer'))
  await waitForCondition(() => text().includes('old bio'), 'the card is open')
  await linkLost()
  server.people.set('peer', displayIdentity('peer', { bio: 'new bio' }))
  await linkUp()
  await waitForCondition(() => text().includes('new bio'), 'the card shows the bio as it is now')
  expect(readsOf('profile-card')).toEqual([['peer'], ['peer']])
})

it('returning to the app reads nothing again while the link stands', async () => {
  await openPartners(['theirs'])
  await act(async () => { noteReturn(); noteForeground('resume'); noteForeground('focus') })
  await settle()
  expect(readsOf('partners')).toEqual([['theirs']])
})

it('closed, the link coming up reads nobody', async () => {
  await openPartners(['theirs'])
  await draw(<PhonePartnersPage user={{ id: 'me', email: '', nickname: 'Me' } as never} active={false} onOpenMe={() => {}} onPushedChange={() => {}} />, ['theirs'])
  await linkLost()
  await linkUp()
  await settle()
  expect(readsOf('partners')).toEqual([['theirs']])
})
