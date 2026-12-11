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

describe('friend requests', () => {
  it('waiting ones, mine and others\', are one request with no person in its filter', async () => {
    const toMyAgent = request('to-agent', 'stranger', myAgent, 'pending', '2026-12-02T00:00:00Z')
    const mine = request('mine', me, 'friend', 'pending', '2026-12-01T00:00:00Z')
    fetchRows.mockImplementation(async () => counted([toMyAgent, mine], 2))

    expect((await contactsService.getPendingRequests()).map(row => row.id)).toEqual(['to-agent', 'mine'])

    const sent = urls()
    expect(sent.map(url => url.pathname.split('/').at(-1))).toEqual(['friend_requests'])
    for (const person of ['sender_id', 'receiver_id']) expect(sent[0]!.searchParams.has(person)).toBe(false)

    // Someone else's request to my agent is still a received request awaiting my answer:
    // no status text, so the row shows accept / ignore.
    const entry = friendRequestEntries([toMyAgent as never], []).find(item => item.request.id === 'to-agent')!
    expect(entry.direction).toBe('received')
    expect(friendRequestStatusKey(entry)).toBeNull()
  })

  it('answered ones are the latest 100 received and the latest 100 sent, with no receiver id list', async () => {
    fetchRows.mockImplementation(async input => Response.json([request(urlOf(input).searchParams.get('sender_id')!, 'a', 'b', 'accepted', '2026-12-01T00:00:00Z')]))
    expect((await contactsService.getDecidedRequests(me)).map(row => row.id)).toEqual([`neq.${me}`, `eq.${me}`])
    for (const url of urls()) {
      expect(url.searchParams.get('status')).toBe('neq.pending')
      expect(url.searchParams.get('limit')).toBe('100')
      expect(url.searchParams.has('receiver_id')).toBe(false)
    }
  })

  it('a read that fails is a failure, not an empty inbox', async () => {
    fetchRows.mockImplementation(async () => Response.json({ message: 'denied' }, { status: 403 }))
    await expect(contactsService.getPendingRequests()).rejects.toThrow()
    await expect(contactsService.getDecidedRequests(me)).rejects.toThrow()
  })
})

// @@@pending-whole — the server's max_rows cuts an answer short without saying so: a pending read that got fewer rows
// than its count fails, naming both numbers.
describe('pending friend requests are read whole', () => {
  const pending = (n: number) => Array.from({ length: n }, (_, i) => request(`p-${i}`, `sender-${i}`, me, 'pending', '2026-12-01T00:00:00Z'))
  const answer = (rows: unknown[], total: number) => fetchRows.mockImplementation(async input =>
    urlOf(input).searchParams.get('status') === 'eq.pending' ? counted(rows, total) : Response.json([]))

  it('1,000 rows of 1,001 is a failure that names both numbers', async () => {
    answer(pending(1000), 1001)
    await expect(contactsService.getPendingRequests()).rejects.toThrow('pending friend requests: the server returned 1000 of 1001 rows')
    expect(urls().filter(url => url.searchParams.get('status') === 'eq.pending').every(url => url.searchParams.get('limit') === null)).toBe(true)
  })

  it('as many rows as the count is the whole inbox', async () => {
    answer(pending(1000), 1000)
    expect(await contactsService.getPendingRequests()).toHaveLength(1000)
  })
})
