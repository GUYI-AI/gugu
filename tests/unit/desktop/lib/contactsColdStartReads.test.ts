// @vitest-environment jsdom
import { setImmediate as nextTurn } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuthSessionBoundary } from '@/lib/authSessionLoss'
import { contactRequests } from '@/lib/contactsReplicas'
import { openImRepository, provideImRepositoryOpener, type AccountImRepository } from '@/lib/imRepository'
import { createMemoryLocalSyncDb } from '@/lib/localSyncDb'
import { displayIdentity } from '../../../support/testHarness'
import { publishRendererSession } from '@/lib/sessionPublication'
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

describe('the requests inbox', () => {
  let repository: AccountImRepository
  let withdraw: () => void
  beforeEach(async () => {
    publishRendererSession('SIGNED_IN', { user: { id: me } } as never)
    repository = await openImRepository(me, { adapter: createMemoryLocalSyncDb() })
    vi.spyOn(repository, 'putIdentities')
    withdraw = provideImRepositoryOpener(me, { open: async () => repository, now: () => repository })
  })
  afterEach(() => {
    withdraw()
    repository.close()
    publishRendererSession('SIGNED_OUT', null)
  })

  const pending = request('waiting', 'ann', me, 'pending', '2026-12-01T00:00:00Z')
  const sent = request('sent', me, 'bob', 'accepted', '2026-12-02T00:00:00Z')
  const people = ['ann', me, 'bob'].map(id => displayIdentity(id))

  function readInbox() {
    const sentPage = Promise.withResolvers<Response>()
    const invitations = Promise.withResolvers<Response>()
    const identities = Promise.withResolvers<Response>()
    fetchRows.mockImplementation(async input => {
      const url = urlOf(input)
      switch (url.pathname.split('/').at(-1)) {
        case 'friend_requests':
          if (url.searchParams.get('status') === 'eq.pending') return counted([pending], 1)
          return url.searchParams.get('sender_id') === `eq.${me}` ? sentPage.promise : Response.json([])
        case 'list_group_invitations_as': return invitations.promise
        case 'directory': return identities.promise
        default: throw new Error(url.pathname)
      }
    })
    return { sentPage, invitations, identities, result: contactRequests.reread() }
  }

  it('reads both friend lists’ people while invitations are pending, then publishes them once', async () => {
    const { sentPage, invitations, identities, result } = readInbox()
    await nextTurn()
    expect(urls().map(url => url.pathname.split('/').at(-1)).sort()).toEqual([
      'friend_requests', 'friend_requests', 'friend_requests', 'list_group_invitations_as',
    ])
    sentPage.resolve(Response.json([sent]))
    await nextTurn()
    const requested = urls().filter(url => url.pathname.endsWith('/directory'))
    identities.resolve(Response.json(people))
    await nextTurn()
    expect(repository.putIdentities).not.toHaveBeenCalled()
    expect(contactRequests.peek().state).toBe('unknown')
    invitations.resolve(Response.json([{ id: 'invite' }]))
    expect(await result).toEqual({ pending: [pending], decided: [sent], invitations: [{ id: 'invite' }] })
    expect(requested.map(url => url.searchParams.get('id'))).toEqual(['in.(ann,owner,bob)'])
    expect(urls()).toHaveLength(5)
    expect(repository.putIdentities).toHaveBeenCalledOnce()
    expect(repository.putIdentities).toHaveBeenCalledWith(people, expect.any(Number))
    expect(repository.snapshot().identity.map(row => row.id).sort()).toEqual(['ann', 'bob', me])
  })

  it('discards identities and propagates a refused invitation read', async () => {
    const { sentPage, invitations, identities, result } = readInbox()
    sentPage.resolve(Response.json([sent]))
    identities.resolve(Response.json(people))
    await nextTurn()
    invitations.resolve(Response.json({ message: 'denied' }, { status: 403 }))
    await expect(result).rejects.toThrow('denied')
    expect(repository.putIdentities).not.toHaveBeenCalled()
  })

  it('does not start a new identity request after the invitations have already failed', async () => {
    const { sentPage, invitations, result } = readInbox()
    invitations.resolve(Response.json({ message: 'denied' }, { status: 403 }))
    await expect(result).rejects.toThrow('denied')
    sentPage.resolve(Response.json([sent]))
    await nextTurn()
    expect(urls()).toHaveLength(4)
    expect(repository.putIdentities).not.toHaveBeenCalled()
  })

  it.each([
    [200, 'Canonical identity bob was not returned'],
    [403, 'denied'],
  ] as const)('keeps list errors ahead of identity errors when invitations answer %i', async (status, message) => {
    const { sentPage, invitations, identities, result } = readInbox()
    sentPage.resolve(Response.json([sent]))
    identities.resolve(Response.json(people.slice(0, 2)))
    await nextTurn()
    invitations.resolve(Response.json(status === 200 ? [] : { message: 'denied' }, { status }))
    await expect(result).rejects.toThrow(message)
    expect(repository.putIdentities).not.toHaveBeenCalled()
  })

  it('does not commit a previous session’s people when invitations arrive late', async () => {
    const { sentPage, invitations, identities, result } = readInbox()
    sentPage.resolve(Response.json([sent]))
    identities.resolve(Response.json(people))
    await nextTurn()
    resetAuthSessionBoundary()
    publishRendererSession('SIGNED_IN', { user: { id: 'someone-else' } } as never)
    invitations.resolve(Response.json([]))
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(repository.putIdentities).not.toHaveBeenCalled()
    expect(contactRequests.peek().state).toBe('unknown')
  })
})
