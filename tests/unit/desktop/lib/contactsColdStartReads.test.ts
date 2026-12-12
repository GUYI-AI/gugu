// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { contactsService } from '@/lib/contacts'
import { readAgentProfileTypes } from '@/lib/identityReadAdapter'
import { IN_FILTER_CHUNK } from '@gugu/core/shared/inChunks'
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

describe('agent profile types', () => {
  it('reads only the listed agents, in chunks, even when the owner has more profiles than the server row cap', async () => {
    // The owner has 1,500 archived agents' profiles beyond the listed ones: more than PostgREST max_rows (1000).
    const listed = Array.from({ length: IN_FILTER_CHUNK + 5 }, (_, index) => `agent-${index}`)
    const all = [...listed, ...Array.from({ length: 1500 }, (_, index) => `archived-${index}`)]
    fetchRows.mockImplementation(async input => {
      const url = urlOf(input)
      if (!url.pathname.endsWith('/agent_profiles')) throw new Error(`Unexpected read: ${url.pathname}`)
      const filter = url.searchParams.get('id')
      // A read without an id list would be answered as the server does: cut to max_rows, counted in full.
      const ids = filter ? filter.slice('in.('.length, -1).split(',').map(id => id.replace(/"/g, '')) : all.slice(0, 1000)
      const rows = ids.filter(id => all.includes(id)).map(id => ({ id, agent_type: 'codex' }))
      return Response.json(rows, { headers: { 'Content-Range': `0-${rows.length - 1}/${filter ? rows.length : all.length}` } })
    })

    const rows = await readAgentProfileTypes(me, listed, new AbortController().signal)

    const sent = urls()
    expect(sent).toHaveLength(2)
    for (const url of sent) {
      expect(url.searchParams.get('owner_id')).toBe(`eq.${me}`)
      expect(url.searchParams.get('id')).toMatch(/^in\.\(/)
    }
    expect(rows.map(row => row.id).sort()).toEqual([...listed].sort())
  })
})
