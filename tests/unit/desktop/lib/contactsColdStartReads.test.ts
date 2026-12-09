// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { contactsService } from '@/lib/contacts'
import { friendRequestEntries, friendRequestStatusKey } from '@/lib/messages/requestHistory'

const fetchRows = vi.hoisted(() => vi.fn<(input: RequestInfo | URL) => Promise<Response>>())

vi.mock('@/lib/supabase', async original => {
  const { createClient } = await import('@supabase/supabase-js')
  const dataClient = createClient('https://contacts.fixture.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchRows },
  })
  return {
    ...await original<typeof import('@/lib/supabase')>(),
    dataClient,
    identityDb: dataClient.schema('identity'),
    chatDb: dataClient.schema('chat'),
  }
})

const me = 'owner'
const myAgent = 'owned-agent'
const request = (id: string, sender: string, receiver: string, status: string, created_at: string) => ({
  id, sender_id: sender, receiver_id: receiver, message: null, status, created_at,
})

const urlOf = (input: RequestInfo | URL) => new URL(input instanceof Request ? input.url : String(input))
const urls = (): URL[] => fetchRows.mock.calls.map(([input]) => urlOf(input))

beforeEach(() => { fetchRows.mockReset() })

describe('received friend requests', () => {
  it('reads requests to me and my agents in two requests with no receiver id list', async () => {
    const toMyAgent = request('to-agent', 'stranger', myAgent, 'pending', '2026-12-02T00:00:00Z')
    const toMe = request('to-me', 'friend', me, 'accepted', '2026-12-01T00:00:00Z')
    fetchRows.mockImplementation(async input => {
      const url = urlOf(input)
      if (!url.pathname.endsWith('/friend_requests')) throw new Error(`Unexpected read: ${url.pathname}`)
      return Response.json(url.searchParams.get('status') === 'eq.pending' ? [toMyAgent] : [toMe])
    })

    const received = await contactsService.getReceivedRequests(me)

    const sent = urls()
    expect(sent).toHaveLength(2)
    for (const url of sent) {
      expect(url.searchParams.get('sender_id')).toBe(`neq.${me}`)
      expect(url.searchParams.has('receiver_id')).toBe(false)
    }
    // The history limit is one limit over the whole list, not one per chunk.
    expect(sent.map(url => url.searchParams.get('limit')).filter(Boolean)).toEqual(['100'])
    expect(received.map(row => row.id)).toEqual(['to-agent', 'to-me'])

    // Someone else's request to my agent is still a received request awaiting my answer:
    // no status text, so the row shows accept / ignore.
    const entry = friendRequestEntries(received, []).find(item => item.request.id === 'to-agent')!
    expect(entry.direction).toBe('received')
    expect(friendRequestStatusKey(entry)).toBeNull()
  })
})
