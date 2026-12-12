// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentModelSelection } from '@/lib/agentModelReplicas'
import { commonGroupChats } from '@/lib/groups/commonGroupChats'
import { contactRelations, userSearch } from '@/lib/contactsReplicas'
import { contactsService } from '@/lib/contacts'
import '@/components/chat/useMessageReference'
import '@/components/markdown/LinkPill'
import { agentFloodAdjustment } from '@/lib/agentFloodAdjustments'
import { agentFailureAutoReply, contactGroups } from '@/lib/contactsReplicas'
import { runtimeCapabilityPolicy } from '@/lib/devices/runtimeCapabilityPolicy'
import { expertCatalog } from '@/lib/experts'
import { groupAnnouncements } from '@/lib/groups/groupAnnouncements'
import { readableTopic } from '@/lib/groups/readableTopic'
import { messageById } from '@/lib/messages/messageById'
import { followRendererSession, queryClient } from '@/lib/replica'

vi.mock('@/lib/supabase', async original => ({
  ...await original<typeof import('@/lib/supabase')>(),
  getCurrentAuthUserId: async () => 'owner',
}))

const urlOf = (input: RequestInfo | URL) => new URL(input instanceof Request ? input.url : String(input))
const resource = (input: RequestInfo | URL) => urlOf(input).pathname.split('/').at(-1)

const send = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('', { status: 520 }))
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', send)
  followRendererSession('SIGNED_IN', 'owner')
})

afterEach(() => {
  queryClient.clear()
  followRendererSession('SIGNED_OUT', null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  send.mockReset()
})

it('cancels pending GET retries in the actual account readers, including both branches of a parallel read', async () => {
  const reads = Promise.allSettled([
    agentFloodAdjustment.fetch('message'), agentFailureAutoReply.fetch('agent'),
    runtimeCapabilityPolicy.fetch(), expertCatalog.fetch(), contactGroups.fetch(), readableTopic.fetch('topic'),
    messageById.fetch('message'), groupAnnouncements.fetch('group'),
  ])
  await vi.advanceTimersByTimeAsync(0)
  expect(send.mock.calls.map(([input]) => resource(input)).sort()).toEqual([
    'agent_flood_adjustments', 'chats', 'contact_group_members', 'contact_groups',
    'expert_uses', 'experts', 'group_announcements', 'gugu_runtime_capability_policy', 'messages_view', 'users',
  ])
  queryClient.clear()
  send.mockClear()
  await vi.advanceTimersByTimeAsync(1000)
  await reads
  expect(send.mock.calls.map(([input]) => resource(input))).toEqual([])
})

it('cancels only the discarded announcements read, even though it builds the request after awaiting the viewer', async () => {
  const chats = () => send.mock.calls.map(([input]) => urlOf(input).searchParams.get('chat_id')).sort()
  const stopFirst = groupAnnouncements.hold('first')
  const stopSecond = groupAnnouncements.hold('second')
  await vi.advanceTimersByTimeAsync(0)
  expect(chats()).toEqual(['eq.first', 'eq.second'])
  stopFirst()
  send.mockClear()
  await vi.advanceTimersByTimeAsync(1000)
  expect(chats()).toEqual(['eq.second'])
  stopSecond()
  send.mockClear()
  await vi.advanceTimersByTimeAsync(2000)
  expect(send).not.toHaveBeenCalled()
})

it('cancels discarded reads even when the same service is used by commands and other queries', async () => {
  const original = { id: 'msg', chat_id: 'room', content: JSON.stringify({ v: 2, app: 'vote', view: 'poll', text: 'Hi' }) }
  const reads = Promise.allSettled([
    agentModelSelection.fetch('agent'), commonGroupChats.fetch('friend'), contactRelations.fetch(),
    queryClient.fetchQuery({ queryKey: ['link-pill-message-prefix', 'owner', 'room', 'abcdef12'] }),
    queryClient.fetchQuery({ queryKey: ['widgetOriginal', 'owner', original] }),
    queryClient.fetchQuery({ queryKey: ['messageReference', 'owner', { kind: 'widget', widgetId: 'w' }] }),
  ])
  await vi.advanceTimersByTimeAsync(0)
  expect(send.mock.calls.map(([input]) => resource(input)).sort()).toEqual([
    'active_friendships', 'active_members', 'agent_model_selections', 'messages_view', 'widgets', 'widgets',
  ])
  queryClient.clear()
  send.mockClear()
  await vi.advanceTimersByTimeAsync(1000)
  await reads
  expect(send.mock.calls.map(([input]) => resource(input))).toEqual([])
})

it('cancels the profile read of only one of contacts and search, including after the search RPC', async () => {
  const agent = { id: 'agent', type: 'agent', owner_user_id: 'owner', display_name: 'A', avatar: null, gugu_number: null,
    bio: null, agent_public: null, desired_status: null, device_id: null, category: null, is_official: null,
    local_path: null, created_at: null, updated_at: null }
  send.mockImplementation(async input => {
    const table = resource(input)
    if (table === 'agent_profiles') return new Response('', { status: 520 })
    return Response.json(['search_users', 'users', 'active_users'].includes(table!) ? [agent] : [])
  })
  const stopSearch = userSearch.hold('A')
  await vi.advanceTimersByTimeAsync(0)
  expect(send.mock.calls.map(([input, init]) => [resource(input), init?.method])).toEqual([
    ['search_users', 'POST'], ['users', 'GET'], ['agent_profiles', 'GET'],
  ])
  const stopContacts = contactRelations.hold()
  await vi.advanceTimersByTimeAsync(0)
  expect(send.mock.calls.filter(([input]) => resource(input) === 'agent_profiles')).toHaveLength(2)
  stopSearch()
  send.mockClear()
  await vi.advanceTimersByTimeAsync(1000)
  expect(send.mock.calls.map(([input]) => resource(input))).toEqual(['agent_profiles'])
  stopContacts()
  send.mockClear()
  await vi.advanceTimersByTimeAsync(2000)
  expect(send).not.toHaveBeenCalled()
})

it('losing a common group query does not cancel or replay the accept operation or its member count', async () => {
  send.mockImplementation(async input => {
    const url = urlOf(input)
    if (resource(input) === 'accept_friend_request_by_id') return Response.json([{ chat_id: 'group', created: true }])
    if (resource(input) === 'chats') return Response.json([{ id: 'group' }])
    if (url.searchParams.has('user_id')) return Response.json([{ chat_id: 'group', notification_level: 'all' }])
    return new Response('', { status: 520 })
  })
  const stop = commonGroupChats.hold('friend')
  const accepting = contactsService.acceptRequest('request')
  await vi.advanceTimersByTimeAsync(0)
  expect(send.mock.calls.filter(([input]) => urlOf(input).searchParams.get('select')?.includes('joined_at'))).toHaveLength(2)
  stop()
  send.mockResolvedValue(Response.json([{ chat_id: 'group', user_id: 'owner' }]))
  const sent = send.mock.calls.length
  await vi.advanceTimersByTimeAsync(1000)
  await expect(accepting).resolves.toMatchObject({ chatId: 'group', member_count: 1 })
  expect(send.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  expect(send.mock.calls.slice(sent).map(([input]) => resource(input))).toEqual(['active_members'])
})
