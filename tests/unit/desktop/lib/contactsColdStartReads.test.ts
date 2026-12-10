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
// An answer with its exact count (PostgREST Content-Range), as a `count: 'exact'` read gets it.
const counted = (rows: unknown[], total: number) => Response.json(rows, { headers: { 'Content-Range': `0-${Math.max(rows.length - 1, 0)}/${total}` } })

describe('received friend requests', () => {
  it('reads requests to me and my agents in two requests with no receiver id list', async () => {
    const toMyAgent = request('to-agent', 'stranger', myAgent, 'pending', '2026-12-02T00:00:00Z')
    const toMe = request('to-me', 'friend', me, 'accepted', '2026-12-01T00:00:00Z')
    fetchRows.mockImplementation(async input => {
      const url = urlOf(input)
      if (!url.pathname.endsWith('/friend_requests')) throw new Error(`Unexpected read: ${url.pathname}`)
      return url.searchParams.get('status') === 'eq.pending' ? counted([toMyAgent], 1) : Response.json([toMe])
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

// @@@pending-whole — the server's max_rows cuts an answer short without saying so: a pending read that got fewer rows
// than its count fails, naming both numbers.
describe('pending friend requests are read whole', () => {
  const pending = (n: number) => Array.from({ length: n }, (_, i) => request(`p-${i}`, `sender-${i}`, me, 'pending', '2026-12-01T00:00:00Z'))
  const answer = (rows: unknown[], total: number) => fetchRows.mockImplementation(async input =>
    urlOf(input).searchParams.get('status') === 'eq.pending' ? counted(rows, total) : Response.json([]))

  it('1,000 rows of 1,001 is a failure that names both numbers, received and sent', async () => {
    answer(pending(1000), 1001)
    await expect(contactsService.getReceivedRequests(me)).rejects.toThrow('received pending friend requests: the server returned 1000 of 1001 rows')
    await expect(contactsService.getSentRequests(me)).rejects.toThrow('sent pending friend requests: the server returned 1000 of 1001 rows')
    expect(urls().filter(url => url.searchParams.get('status') === 'eq.pending').every(url => url.searchParams.get('limit') === null)).toBe(true)
  })

  it('as many rows as the count is the whole inbox', async () => {
    answer(pending(1000), 1000)
    expect(await contactsService.getReceivedRequests(me)).toHaveLength(1000)
  })
})
