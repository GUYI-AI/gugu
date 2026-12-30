// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  AGENT_PRESENCE_EVENT_WINDOW_MS,
  getAgentPresenceSnapshot,
  setPresenceBusContext,
  subscribeAgentPresence,
  subscribeAgentPresenceChanges,
  subscribeAgentPresenceRosters,
} from '../../../../apps/desktop/src/lib/agentPresenceStore'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
import { announceRosterChanges } from '../../../../apps/desktop/src/lib/rosterChanges'
import { freshLink } from '../../../support/freshLink'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  dataClient: { schema: () => ({ rpc }) },
}))
vi.mock('../../../../apps/desktop/src/platform/desktopIpc', () => ({ desktopIpc: () => undefined }))
vi.mock('../../../../apps/desktop/src/lib/perfCounters', () => ({ recordPresenceBatch: vi.fn() }))
const bus = vi.hoisted(() => ({
  topic: null as null | { userId: string; event: string; deliver: (payload: unknown) => void; onSubscribed?: () => void },
  unsubscribe: vi.fn(),
  subscribes: 0,
}))
vi.mock('../../../../apps/desktop/src/lib/connection', () => ({
  // No connection comes about, until a case says it stands.
  listen: (name: string, event: string, deliver: (payload: unknown) => void, onState: (state: 'stood' | 'unanswered') => void) => {
    bus.subscribes += 1
    bus.topic = { userId: name.split(':')[2]!, event, deliver, onSubscribed: () => onState('stood') }
    queueMicrotask(() => onState('unanswered'))
    return bus.unsubscribe
  },
}))

function wirePresence(id: string, updatedAt = '2026-11-27T01:00:00Z', model = 'Fixture model') {
  return {
    agent_user_id: id, account_status: 'active', updated_at: updatedAt,
    desired_status: 'online', device_status: 'online', agent_type: 'codex', model_name: model,
  }
}

function snapshot(id: string, updatedAt?: string, model?: string) {
  return { status: 'presence', presence: wirePresence(id, updatedAt, model) }
}

function response(results: Record<string, unknown>) {
  return { data: { results }, error: null }
}

/** Answers every asked id with a presence row. */
const echo = (updatedAt?: string, model?: string) => async (_name: string, { p_agent_user_ids }: { p_agent_user_ids: string[] }) =>
  response(Object.fromEntries(p_agent_user_ids.map(id => [id, snapshot(id, updatedAt, model)])))
const asked = () => rpc.mock.calls.map(([, args]) => args.p_agent_user_ids as string[])
const says = (...ids: string[]) => bus.topic!.deliver({ agent_user_ids: ids })
const look = (ids: readonly string[]) => { const offs = ids.map(id => subscribeAgentPresence(id, vi.fn())); return () => { for (const off of offs) off() } }
async function listening() { const stop = subscribeAgentPresenceChanges('fixture-owner'); await vi.waitFor(() => expect(bus.topic).not.toBeNull()); return stop }

beforeEach(() => {
  freshLink()
  rpc.mockReset()
  bus.unsubscribe.mockClear()
  bus.topic = null
  bus.subscribes = 0
  setPresenceBusContext({ currentUserId: 'fixture-owner' })
})

afterEach(() => {
  setPresenceBusContext({ currentUserId: null })
})

it('settles one batched read per identity, retaining distinct errors and valid values', async () => {
  const ids = ['ready', 'missing', 'denied', 'not-found', 'unknown', 'malformed']
  rpc.mockResolvedValueOnce(response({
    ready: snapshot('ready'),
    denied: { status: 'unauthorized' },
    'not-found': { status: 'not_found' },
    unknown: { status: 'unexpected' },
    malformed: { status: 'presence', presence: { agent_user_id: 'malformed' } },
  }))
  const away = look(ids)
  await vi.waitFor(() => expect(getAgentPresenceSnapshot('ready')).toMatchObject({
    source: 'snapshot', error: null, payload: { modelName: 'Fixture model' },
  }))
  away()
  expect(rpc).toHaveBeenCalledExactlyOnceWith('get_agent_presence_batch', { p_agent_user_ids: ids })
  expect(ids.slice(1).map(id => getAgentPresenceSnapshot(id)?.error)).toEqual([
    'Agent presence batch omitted missing',
    'Agent presence is not viewable by current user',
    'Agent presence not found: not-found',
    'Unknown agent presence batch status for unknown',
    'Invalid agent presence snapshot',
  ])
})

it('a change while a read is out: that answer is drawn, and the agent is read again', async () => {
  const id = 'racing'
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<ReturnType<typeof response>>()
  rpc.mockImplementationOnce(() => { started.resolve(); return pending.promise })
  rpc.mockResolvedValueOnce(response({ [id]: snapshot(id, '2026-11-27T03:00:00Z', 'After the change') }))
  const stop = await listening(), away = look([id])
  try {
    await started.promise
    says(id)
    pending.resolve(response({ [id]: snapshot(id) }))
    await vi.waitFor(() => expect(getAgentPresenceSnapshot(id)?.payload?.modelName).toBe('After the change'))
    expect(rpc).toHaveBeenCalledTimes(2)
  } finally { away(); stop() }
})

describe('read only while looked at and not fresh', () => {
  beforeEach(() => { vi.useFakeTimers(); rpc.mockImplementation(echo()) })
  afterEach(() => vi.useRealTimers())
  const pass = (ms = AGENT_PRESENCE_EVENT_WINDOW_MS) => vi.advanceTimersByTimeAsync(ms)

  it('looked at again: nothing, however long ago it was read; changed meanwhile: once', async () => {
    const stop = await listening()
    look(['one'])(); await pass()
    expect(asked()).toEqual([['one']])
    await pass(3_600_000)
    look(['one'])(); await pass()
    expect(asked()).toHaveLength(1)
    says('one'); await pass()
    expect(asked(), 'nobody looks at it').toHaveLength(1)
    look(['one'])(); await pass()
    expect(asked()).toEqual([['one'], ['one']])
    stop()
  })

  it('the channel stands again: one batch of those on screen, at once; what is drawn stays until it answers; the others when looked at', async () => {
    const known = Array.from({ length: 300 }, (_, index) => `known-${index}`)
    const stop = await listening()
    const all = look(known); await pass()
    expect(asked().map(ids => ids.length)).toEqual([200, 100])
    const ten = look(known.slice(0, 10))
    all(); await pass()
    rpc.mockClear()
    const answer = Promise.withResolvers<ReturnType<typeof response>>()
    rpc.mockImplementationOnce(() => answer.promise)
    bus.topic!.onSubscribed!(); await pass(0)
    expect(asked()).toEqual([known.slice(0, 10)])
    expect(getAgentPresenceSnapshot('known-0')?.payload?.modelName).toBe('Fixture model')
    answer.resolve(response(Object.fromEntries(known.slice(0, 10).map(id => [id, snapshot(id, '2026-11-27T02:00:00Z', 'After back')]))))
    await pass()
    expect(getAgentPresenceSnapshot('known-0')?.payload?.modelName).toBe('After back')
    look(known.slice(290))(); await pass()
    look(known.slice(0, 10))(); await pass()
    expect(asked()).toEqual([known.slice(0, 10), known.slice(290)])
    ten(); stop()
  })

  it('a read that failed is tried on the clock, and no push brings it forward; "not viewable" is an answer, not a failure', async () => {
    rpc.mockReset().mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } })
    const stop = await listening(), away = look(['failing', 'failing too'])
    await pass(0)
    expect(getAgentPresenceSnapshot('failing')?.error).toBe('Failed to fetch')
    says('failing'); await pass(900)
    expect(asked()).toHaveLength(1)
    rpc.mockResolvedValue(response({ failing: snapshot('failing'), 'failing too': { status: 'unauthorized' } }))
    await pass(200)
    expect(asked(), 'those that failed together go again together').toEqual([['failing', 'failing too'], ['failing', 'failing too']])
    await pass(60_000)
    expect(asked()).toHaveLength(2)
    expect(getAgentPresenceSnapshot('failing')?.error).toBeNull()
    away(); stop()
  })

  it('looked at without a link: sent once each time somebody begins to look, not by itself, and read once it is back', async () => {
    link.os(false)
    rpc.mockReset().mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } })
    const away = look(['waiting']), too = look(['waiting']); await pass(60_000)
    expect(asked()).toEqual([['waiting']])
    away(); too()
    const back = look(['waiting']); await pass(60_000)
    expect(asked()).toEqual([['waiting'], ['waiting']])
    rpc.mockReset().mockImplementation(async (_name: string, { p_agent_user_ids }: { p_agent_user_ids: string[] }) =>
      response(Object.fromEntries(p_agent_user_ids.map(id => [id, snapshot(id)]))))
    link.os(true); await pass(10)
    expect(asked()).toEqual([['waiting']])
    back()
  })

  // An agent I could not see becomes visible when it takes a seat in a group of mine (gugu-dev#181).
  it('somebody takes a seat: asked again only if it was not viewable; a room nobody looks at names nobody, so all of those', async () => {
    rpc.mockReset().mockImplementation(async (_name: string, { p_agent_user_ids }: { p_agent_user_ids: string[] }) =>
      response(Object.fromEntries(p_agent_user_ids.map(id => [id, id === 'seen' ? snapshot(id) : { status: 'unauthorized' }]))))
    const stop = subscribeAgentPresenceRosters('fixture-owner'), away = look(['seen', 'unseen', 'another']); await pass()
    rpc.mockClear()
    announceRosterChanges('someone-else', [{ chatId: 'g', memberId: 'unseen', left: false }])
    announceRosterChanges('fixture-owner', [{ chatId: 'g', memberId: 'unseen', left: true }, { chatId: 'g', memberId: 'seen', left: false }]); await pass()
    expect(asked()).toEqual([])
    announceRosterChanges('fixture-owner', [{ chatId: 'g', memberId: 'unseen', left: false }]); await pass()
    expect(asked()).toEqual([['unseen']])
    announceRosterChanges('fixture-owner', [{ chatId: 'g', memberId: null, left: false }]); await pass()
    expect(asked()).toEqual([['unseen'], ['unseen', 'another']])
    away(); stop()
  })

  it('another account signs in: what was asked for the last one says nothing, and what is on screen is read for this one', async () => {
    const late = Promise.withResolvers<ReturnType<typeof response>>()
    rpc.mockImplementationOnce(() => late.promise)
    const away = look(['shared']); await pass()
    setPresenceBusContext({ currentUserId: 'someone-else' })
    rpc.mockResolvedValueOnce(response({ shared: { status: 'unauthorized' } }))
    late.resolve(response({ shared: snapshot('shared') })); await pass()
    expect(getAgentPresenceSnapshot('shared')).toMatchObject({ payload: null, error: 'Agent presence is not viewable by current user' })
    expect(asked()).toHaveLength(2)
    away()
  })
})

it('gathers a burst of agent_presence_changed events into one batched read per window', async () => {
  vi.useFakeTimers()
  const ids = Array.from({ length: 300 }, (_, index) => `burst-${index}`)
  rpc.mockImplementation(async (_name: string, { p_agent_user_ids }: { p_agent_user_ids: string[] }) =>
    response(Object.fromEntries(p_agent_user_ids.map(id => [id, snapshot(id, '2026-11-27T02:00:00Z', 'Changed')]))))
  const unsubscribes = ids.map(id => subscribeAgentPresence(id, vi.fn()))
  const stop = subscribeAgentPresenceChanges('fixture-owner')
  try {
    await vi.waitFor(() => expect(bus.topic).not.toBeNull())
    await vi.runAllTimersAsync()
    rpc.mockClear()
    expect(bus.topic).toMatchObject({ userId: 'fixture-owner', event: 'agent_presence_changed' })
    // Events of at most 50 ids, each id in three adjacent events (realtime's own `id` field is not read), one unobserved
    // agent, and one malformed event that is logged and dropped.
    for (let round = 0; round < 3; round++) {
      for (let first = 0; first < ids.length; first += 50) bus.topic?.deliver({ agent_user_ids: ids.slice(first, first + 50), id: round })
    }
    bus.topic?.deliver({ agent_user_ids: ['never-observed'] })
    bus.topic?.deliver({ agent_user_id: 'burst-0' })
    expect(rpc).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    // 300 distinct observed agents: one read, split only by the server's 200-id limit.
    expect(rpc.mock.calls.map(([, args]) => args.p_agent_user_ids.length)).toEqual([200, 100])
    expect(getAgentPresenceSnapshot('burst-299')?.payload?.modelName).toBe('Changed')
  } finally {
    stop()
    for (const unsubscribe of unsubscribes) unsubscribe()
    vi.useRealTimers()
  }
})

it('one event naming several agents goes into the same window as the single-id events around it', async () => {
  vi.useFakeTimers()
  const ids = ['several-a', 'several-b', 'several-c']
  rpc.mockImplementation(async (_name: string, { p_agent_user_ids }: { p_agent_user_ids: string[] }) =>
    response(Object.fromEntries(p_agent_user_ids.map(id => [id, snapshot(id)]))))
  const unsubscribes = ids.map(id => subscribeAgentPresence(id, vi.fn()))
  const stop = subscribeAgentPresenceChanges('fixture-owner')
  try {
    await vi.waitFor(() => expect(bus.topic).not.toBeNull())
    await vi.runAllTimersAsync()
    rpc.mockClear()
    bus.topic?.deliver({ agent_user_ids: ['several-a'] })
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS - 1)
    bus.topic?.deliver({ agent_user_ids: ['several-b', 'several-c', 'several-a'] })
    expect(rpc).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('get_agent_presence_batch', { p_agent_user_ids: ids })
  } finally {
    stop()
    for (const unsubscribe of unsubscribes) unsubscribe()
    vi.useRealTimers()
  }
})

describe('an event that carries the values', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const pass = (ms = AGENT_PRESENCE_EVENT_WINDOW_MS) => vi.advanceTimersByTimeAsync(ms)
  const value = (id: string, revision: number | undefined, model: string, updatedAt = '2026-11-27T01:00:00Z') => ({
    status: 'presence',
    presence: { ...wirePresence(id, updatedAt, model), ...(revision === undefined ? {} : { presence_revision: revision }) },
  })
  const carries = (presences: Record<string, unknown>) => bus.topic!.deliver({ agent_user_ids: Object.keys(presences), presences })
  const model = (id: string) => getAgentPresenceSnapshot(id)?.payload?.modelName
  const answers = (revision: number, name: string) => rpc.mockImplementation(async (_fn: string, { p_agent_user_ids }: { p_agent_user_ids: string[] }) =>
    response(Object.fromEntries(p_agent_user_ids.map(id => [id, value(id, revision, name)]))))

  it('is drawn at the end of the window without a read, and the newest of a burst wins', async () => {
    answers(1, 'read')
    const stop = await listening(), away = look(['one'])
    await pass()
    carries({ one: value('one', 3, 'third') })
    carries({ one: value('one', 2, 'second') })
    expect(model('one')).toBe('read')
    await pass()
    expect(model('one')).toBe('third')
    expect(asked()).toEqual([['one']])
    away(); stop()
  })

  it('by revision, not by arrival or row time: an older value never replaces a newer one', async () => {
    answers(5, 'read')
    const stop = await listening(), away = look(['one'])
    await pass()
    carries({ one: value('one', 4, 'older', '2026-11-27T09:00:00Z') }); await pass()
    expect(model('one')).toBe('read')
    carries({ one: value('one', 6, 'newer', '2026-11-27T00:00:00Z') }); await pass()
    expect(model('one')).toBe('newer')
    expect(asked()).toHaveLength(1)
    away(); stop()
  })

  it('a value without a revision, not_found or unreadable is read as before', async () => {
    answers(1, 'read')
    const stop = await listening(), away = look(['bare', 'gone', 'broken', 'missing'])
    await pass()
    bus.topic!.deliver({
      agent_user_ids: ['bare', 'gone', 'broken', 'missing'],
      presences: { bare: value('bare', undefined, 'x'), gone: { status: 'not_found' }, broken: { status: 'presence', presence: {} } },
    })
    await pass()
    expect(asked().at(-1)).toEqual(['bare', 'gone', 'broken', 'missing'])
    away(); stop()
  })

  it('a value still waiting when another account signs in is dropped', async () => {
    answers(1, 'read')
    const stop = await listening(), away = look(['one'])
    await pass()
    carries({ one: value('one', 2, 'of the account left') })
    setPresenceBusContext({ currentUserId: 'another' })
    await pass()
    expect(model('one')).toBe('read')
    away(); stop()
  })
})

it('reads every observed agent again whenever the topic is (re)subscribed', async () => {
  const id = 'resubscribed'
  rpc.mockResolvedValueOnce(response({ [id]: snapshot(id) }))
  rpc.mockResolvedValueOnce(response({ [id]: snapshot(id, '2026-11-27T02:00:00Z', 'Changed while away') }))
  const unsubscribe = subscribeAgentPresence(id, vi.fn())
  const stop = subscribeAgentPresenceChanges('fixture-owner')
  try {
    await vi.waitFor(() => expect(bus.topic).not.toBeNull())
    await vi.waitFor(() => expect(getAgentPresenceSnapshot(id)?.source).toBe('snapshot'))
    bus.topic?.onSubscribed?.()
    await vi.waitFor(() => expect(getAgentPresenceSnapshot(id)?.payload?.modelName).toBe('Changed while away'))
    expect(rpc).toHaveBeenCalledTimes(2)
  } finally {
    stop()
    unsubscribe()
  }
  expect(bus.unsubscribe).toHaveBeenCalledOnce()
})

it('an unsubscribe before the topic module loads leaves no subscription behind', async () => {
  subscribeAgentPresenceChanges('fixture-owner')()
  const second = subscribeAgentPresenceChanges('fixture-owner')
  await vi.waitFor(() => expect(bus.topic).not.toBeNull())
  second()
  expect(bus.subscribes).toBe(1)
  expect(bus.unsubscribe).toHaveBeenCalledOnce()
})

it('reconciles startup on remote snapshots, preserving reachability and ignoring stale starts', async () => {
  const id = 'remote-agent'
  const states = [
    [1, 'resuming', 'online', 'resuming'],
    [3, null, 'online', 'online'],
    [2, 'resuming', 'online', 'online'],
    [4, 'starting', 'online', 'starting'],
    [5, 'failed', 'online', 'error'],
    [6, 'resuming', 'offline', 'offline'],
  ] as const
  for (const [stamp, phase, device] of states) {
    rpc.mockResolvedValueOnce(response({ [id]: { status: 'presence', presence: {
      ...wirePresence(id, new Date(stamp * 1000).toISOString()), device_id: 'remote', device_status: device,
      agent_status: 'idle', agent_status_detail: 'plain', agent_start_phase: phase,
    } } }))
  }
  const stop = await listening()
  const away = look([id])
  try {
    for (const [index, [, , , expected]] of states.entries()) {
      bus.topic!.onSubscribed!()
      await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(index + 1))
      expect(getAgentPresenceSnapshot(id)).toMatchObject({ presentation: { tone: expected }, reading: { status: 'idle', detail: 'plain' } })
    }
  } finally { away(); stop() }
})
