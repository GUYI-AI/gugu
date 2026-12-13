// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

// PostgREST no longer retries (one retry layer). Observe the request while it is still in flight.
const send = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_, reject) => {
  const signal = init?.signal
  signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
}))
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

it('cancels pending GETs in the actual account readers, including both branches of a parallel read', async () => {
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
  for (const [, init] of send.mock.calls) expect(init?.signal?.aborted).toBe(false)
  queryClient.clear()
  for (const [, init] of send.mock.calls) expect(init?.signal?.aborted).toBe(true)
  send.mockClear()
  await vi.advanceTimersByTimeAsync(1000)
  await reads
  expect(send.mock.calls.map(([input]) => resource(input))).toEqual([])
})

it('cancels only the discarded announcements read, even though it builds the request after awaiting the viewer', async () => {
  const chats = () => send.mock.calls.filter(([, init]) => !init?.signal?.aborted).map(([input]) => urlOf(input).searchParams.get('chat_id')).sort()
  const stopFirst = groupAnnouncements.hold('first')
  const stopSecond = groupAnnouncements.hold('second')
  await vi.advanceTimersByTimeAsync(0)
  expect(chats()).toEqual(['eq.first', 'eq.second'])
  stopFirst()
  expect(chats()).toEqual(['eq.second'])
  stopSecond()
  expect(chats()).toEqual([])
  send.mockClear()
  await vi.advanceTimersByTimeAsync(2000)
  expect(send).not.toHaveBeenCalled()
})
