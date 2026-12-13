// @vitest-environment jsdom
// App architecture I5: the App page's 「给了…」 summary agrees with the runtime. Switched off here, or its agent tools taken back,
// no agent gets them whoever it is given to — the summary says so instead of listing who it is 「given to」.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'

// The section reads who an App is given to through the host's API (`appGiven(hostKey, id)`): another machine's key, answered
// here. The places are the chat list's own cells, held by the chat store this section sits under.
vi.mock('@renderer/lib/ipc', () => ({ rpc: { extensions: {} }, rpcOn: () => ({ extensions: api }), events: { on: () => () => {} }, onMachineEvent: () => () => {} }))
const { AppGivenSection } = await import('../../../../apps/desktop/src/session/renderer/features/apps/panel/app-given-section')
const { ChatStoreProvider } = await import('../../../../apps/desktop/src/store/chatContext')
const { AuthContext } = await import('../../../../apps/desktop/src/store/auth')
const { placesOfChats } = await import('../../../../apps/desktop/src/session/shared/extensions/app-places')

let harness: ReturnType<typeof createReactHarness>
// Which agents an App is given to are the signed-in account's (account scope): read for a signed-in account, as in the product.
const { followRendererSession } = await import('../../../../apps/desktop/src/lib/replica')
beforeEach(() => { answer.fail = false; answer.given = { hereGiven: ['here:all'], enabled: [] }; list.read = true; followRendererSession('SIGNED_IN', 'owner'); harness = createReactHarness() })
afterEach(() => harness.cleanup())

const answer = vi.hoisted(() => ({ fail: false, given: { hereGiven: ['here:all'], enabled: [] as string[] } }))
const api = vi.hoisted(() => ({
  appGiven: async () => (answer.fail ? { success: false as const, error: 'machine unreachable' } : { success: true as const, data: answer.given }),
  changeAppPlaces: async () => ({ success: true as const }),
}))
const at = '2026-12-01T00:00:00Z'
const row = (id: string, kind: 'group' | 'dm' | 'topic', extra: Record<string, unknown> = {}) => ({
  id, kind, status: 'active', name: id.toUpperCase(), avatar: null, created_at: at, last_message_at: at, last_message_preview: null,
  first_unread: null, calls: 0, first_call: null, pinned_message_id: null, last_read_seq: 0, next_message_seq: 1, ...extra,
})
const person = (id: string, type: 'human' | 'agent', owner: string | null = null) => ({ id, type, display_name: `${id}-name`, avatar: null, owner_user_id: owner, created_at: null, gugu_number: null })
// The owner's chat list: group G (3 seats) with topic T grown out of it, a private chat with their agent, one with a friend.
const list = vi.hoisted(() => ({ read: true }))
const store = () => ({
  chats: [row('g', 'group'), row('t', 'topic', { source_chat_id: 'g' }), row('dm-a', 'dm', { peer_user_id: 'agent-1' }), row('dm-f', 'dm', { peer_user_id: 'friend' })],
  identitiesById: { 'agent-1': person('agent-1', 'agent', 'owner'), friend: person('friend', 'human') },
  rosterIds: { g: ['owner', 'agent-1', 'friend'] },
  chatsRead: list.read,
})
let hosts = 0
async function section(blocked?: 'off' | 'revoked') {
  const node = createNode(AppGivenSection, { hostKey: `remote:given-${++hosts}`, extensionId: 'searcher', api: api as never, ...(blocked ? { blocked } : {}) })
  const auth = { user: { id: 'owner' }, loading: false, status: 'signed-in', updateUser: () => {}, logout: async () => ({ success: true }) }
  // The chat store's other cells are never read here: only the list's rows, identities, rosters and whether it was read.
  await harness.render(createNode(AuthContext.Provider, { value: auth }, createNode(ChatStoreProvider, { value: store() as never }, node)))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  return harness.container
}

describe('I5 — the 「给了…」 summary says what the runtime does', () => {
  it('switched off here: says no agent gets its tools, not 「given to all agents here」', async () => {
    const root = await section('off')
    expect(root.querySelector('[data-testid="app-given-blocked"]')).not.toBeNull()
  })

  it('its agent tools taken back: says so', async () => {
    const root = await section('revoked')
    expect(root.querySelector('[data-testid="app-given-blocked"]')).not.toBeNull()
  })

  it('[control] on and allowed: the summary lists who it is given to', async () => {
    const root = await section()
    expect(root.querySelector('[data-testid="app-given-blocked"]')).toBeNull()
    expect(root.querySelector('[data-testid="app-given-searcher"]')).not.toBeNull()
    // Given to every agent here (this computer's half): drawn as given, with its tile — not 「given to nobody」.
    expect(root.querySelector('[data-testid="app-places-summary"] span')).not.toBeNull()
  })
})

it('a refresh that fails over places read before says it failed with a retry; the places stay drawn', async () => {
  const root = await section()
  expect(root.querySelector('[data-testid="app-given-searcher"]')).not.toBeNull()
  answer.fail = true
  const { appGiven } = await import('../../../../apps/desktop/src/session/renderer/features/apps/market-replicas')
  await act(async () => { await appGiven.refresh(`remote:given-${hosts}`, 'searcher').catch(() => undefined) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(root.querySelector('[role="alert"]')).not.toBeNull()
  expect(root.querySelector('[data-testid="app-given-searcher"]')).not.toBeNull()
})

describe('the places are the chat list\'s own (app-given: the host answers only who it is given to)', () => {
  it('a group and the owner\'s agent the host names as given are drawn from the list, each by its own name', async () => {
    answer.given = { hereGiven: [], enabled: ['g', 'dm-a'] }
    const root = await section()
    const summary = root.querySelector('[data-testid="app-places-summary"]')?.textContent ?? ''
    expect(summary).toContain('G')
    expect(summary).toContain('agent-1-name')
  })

  it('before the chat list\'s first read nothing is drawn as given (an empty list is not known yet)', async () => {
    list.read = false
    const root = await section()
    expect(root.querySelector('[data-testid="app-given-searcher"]')).toBeNull()
  })

  it('placesOfChats: this computer first, the owner\'s own agent (not a friend), each active group with its roster\'s count and its topics\' names', () => {
    const { chats, identitiesById, rosterIds } = store()
    const places = placesOfChats(chats as never, identitiesById, rosterIds, { me: 'owner', enabled: new Set(['here:all', 'g']) })
    expect(places.map((place) => [place.id, place.kind, place.enabled])).toEqual([['here:all', 'here', true], ['dm-a', 'agent', false], ['g', 'group', true]])
    expect(places[2]).toMatchObject({ memberCount: 3, topics: ['T'] })
  })
})
