// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { contactsService } from '@/lib/contacts'
import { chatDb } from '@/lib/supabase'

const fetchLists = vi.hoisted(() => vi.fn<(input: RequestInfo | URL) => Promise<Response>>())

vi.mock('@/lib/supabase', async original => {
  const { createClient } = await import('@supabase/supabase-js')
  const dataClient = createClient('https://contacts.fixture.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchLists },
  })
  return {
    ...await original<typeof import('@/lib/supabase')>(),
    dataClient,
    identityDb: dataClient.schema('identity'),
    chatDb: dataClient.schema('chat'),
  }
})

const ownerId = 'contact-owner'
const agent = {
  id: 'owned-agent', type: 'agent', display_name: 'Owned agent', avatar: null, gugu_number: null,
  bio: null, owner_user_id: ownerId, agent_public: null, desired_status: null, device_id: null,
  category: null, is_official: null, local_path: null, created_at: null, updated_at: null,
}
const group = {
  id: 'group', owner_user_id: ownerId, name: 'Contacts', sort_order: 0,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}

function respondWithNull(table: string, otherRows: Record<string, unknown[]> = {}) {
  fetchLists.mockImplementation(async input => {
    const url = new URL(String(input))
    const resource = url.pathname.split('/').at(-1)!
    if (resource !== table && !Object.hasOwn(otherRows, resource)) {
      throw new Error(`Unexpected contacts read: ${resource}`)
    }
    return Response.json(resource === table ? null : otherRows[resource])
  })
}

beforeEach(() => {
  fetchLists.mockReset()
})
afterEach(() => vi.restoreAllMocks())

it('uses an empty discoverable group list when the RPC returns a null JSON body', async () => {
  respondWithNull('search_discoverable_groups')
  await expect(contactsService.searchDiscoverableGroups('group')).resolves.toEqual([])
  expect(fetchLists).toHaveBeenCalledTimes(1)
})

describe('discoverable group searches', () => {
  it.each([undefined, null])('sends an empty query for a missing argument (%s)', async (query) => {
    fetchLists.mockResolvedValueOnce(Response.json([]))
    const rpc = vi.spyOn(chatDb, 'rpc')
    await Reflect.apply(contactsService.searchDiscoverableGroups, contactsService, [query])

    expect(rpc).toHaveBeenLastCalledWith('search_discoverable_groups', {
      p_query: '',
      p_limit: 30,
    })
  })
})

it('still returns owned agents when the friendships query returns a null JSON body', async () => {
  respondWithNull('active_friendships', { active_users: [agent], contact_overrides: [] })
  await expect(contactsService.getContacts(ownerId)).resolves.toEqual([{ ...agent, alias: null, project_path: null }])
  expect(fetchLists).toHaveBeenCalledTimes(3)
})

it('an owned agent\'s project is its working directory, with no read of agent profiles', async () => {
  const placedAgent = { ...agent, device_id: 'machine', local_path: '/work/owned-agent' }
  respondWithNull('active_friendships', { active_users: [placedAgent], contact_overrides: [] })
  await expect(contactsService.getContacts(ownerId)).resolves.toEqual([
    { ...placedAgent, alias: null, project_path: '/work/owned-agent' },
  ])
})

it('still returns contacts without aliases when the overrides query returns a null JSON body', async () => {
  respondWithNull('contact_overrides', { active_friendships: [], active_users: [agent] })
  await expect(contactsService.getContacts(ownerId)).resolves.toEqual([{ ...agent, alias: null, project_path: null }])
  expect(fetchLists).toHaveBeenCalledTimes(3)
})

it('uses empty user search results when the RPC returns a null JSON body', async () => {
  respondWithNull('search_users')
  await expect(contactsService.searchUsers('user')).resolves.toEqual([])
  expect(fetchLists).toHaveBeenCalledTimes(1)
})

it('keeps groups without members when the membership query returns a null JSON body', async () => {
  respondWithNull('contact_group_members', { contact_groups: [group] })
  await expect(contactsService.getContactGroups(ownerId)).resolves.toEqual([{ id: group.id, name: group.name, sort_order: group.sort_order, contactIds: [] }])
  expect(fetchLists).toHaveBeenCalledTimes(2)
})

it('uses an empty contacts group list when the groups query returns a null JSON body', async () => {
  respondWithNull('contact_groups', { contact_group_members: [] })
  await expect(contactsService.getContactGroups(ownerId)).resolves.toEqual([])
  expect(fetchLists).toHaveBeenCalledTimes(2)
})

// Accepting a request that makes a group reads no members: the group's seats are its roster cell's, read by the chat
// projection when the group joins my list (@@@roster-cell), and the count drawn is that cell's.
it('accepting a request that makes a group asks only the accept: no read of the group\'s members', async () => {
  const asked: string[] = []
  fetchLists.mockImplementation(async input => {
    asked.push(new URL(String(input)).pathname.split('/').at(-1)!)
    return Response.json([{ chat_id: 'g-new', name: 'Trio', kind: 'group', created: true }])
  })
  await expect(contactsService.acceptRequest('req-1')).resolves.toEqual({ chatId: 'g-new', name: 'Trio', kind: 'group', created: true })
  expect(asked).toEqual(['accept_friend_request_by_id'])
})
