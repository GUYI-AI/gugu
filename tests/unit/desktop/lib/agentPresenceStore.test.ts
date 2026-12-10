import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  AGENT_PRESENCE_EVENT_WINDOW_MS,
  agentPresenceChanged,
  getAgentPresenceSnapshot,
  setPresenceBusContext,
  subscribeAgentPresence,
  subscribeAgentPresenceChanges,
  subscribeAgentPresenceRosters,
} from '../../../../apps/desktop/src/lib/agentPresenceStore'
import { announceRosterChanges } from '../../../../apps/desktop/src/lib/rosterChanges'
import { forgetChannel, noteChannel, noteReturn } from '../../../../apps/desktop/src/lib/connection/connectionOwner'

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
vi.mock('../../../../apps/desktop/src/lib/realtimeChannel', () => ({
  subscribePrivateUserEventBus: (userId: string, event: string, deliver: (payload: unknown) => void, options: { onSubscribed?: () => void } = {}) => {
    bus.subscribes += 1
    bus.topic = { userId, event, deliver, onSubscribed: options.onSubscribed }
    return { userId }
  },
  unsubscribePrivateUserEventBus: bus.unsubscribe,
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
function echo(updatedAt?: string, model?: string) {
  return async (_name: string, { p_agent_user_ids }: { p_agent_user_ids: string[] }) =>
    response(Object.fromEntries(p_agent_user_ids.map(id => [id, snapshot(id, updatedAt, model)])))
}

beforeEach(() => {
  rpc.mockReset()
  bus.unsubscribe.mockClear()
  bus.topic = null
  bus.subscribes = 0
  setPresenceBusContext({ currentUserId: 'fixture-owner' })
})

afterEach(() => {
  setPresenceBusContext({ currentUserId: null })
})

// An agent I could not see yet becomes visible when it takes a seat in a group I sit in: a roster cell moving (@@@roster-changes)
// asks again for the agents not seen last time, and only those; another account's roster says nothing to this one.
it('asks again for an unseen agent that took a seat; a seen one, one that left and another account are not asked', async () => {
  rpc.mockResolvedValueOnce(response({ seen: snapshot('seen'), unseen: { status: 'unauthorized' } }))
  const unsubscribe = ['seen', 'unseen'].map(id => subscribeAgentPresence(id, vi.fn()))
  const stop = subscribeAgentPresenceRosters('fixture-owner')
  try {
    await vi.waitFor(() => expect(getAgentPresenceSnapshot('unseen')?.error).toBe('Agent presence is not viewable by current user'))
    rpc.mockResolvedValueOnce(response({ unseen: snapshot('unseen') }))
    announceRosterChanges('someone-else', [{ chatId: 'g-1', memberId: 'unseen', left: false }])
    announceRosterChanges('fixture-owner', [{ chatId: 'g-1', memberId: 'unseen', left: true }, { chatId: 'g-1', memberId: 'seen', left: false }])
    expect(rpc).toHaveBeenCalledTimes(1)
    announceRosterChanges('fixture-owner', [{ chatId: 'g-1', memberId: 'unseen', left: false }])
    await vi.waitFor(() => expect(getAgentPresenceSnapshot('unseen')).toMatchObject({ error: null, source: 'snapshot' }))
    expect(rpc).toHaveBeenLastCalledWith('get_agent_presence_batch', { p_agent_user_ids: ['unseen'] })
  } finally {
    stop()
    for (const off of unsubscribe) off()
  }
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
  const unsubscribe = ids.map(id => subscribeAgentPresence(id, vi.fn()))
  await vi.waitFor(() => expect(getAgentPresenceSnapshot('ready')).toMatchObject({
    source: 'snapshot', error: null, payload: { modelName: 'Fixture model' },
  }))
  for (const off of unsubscribe) off()
  expect(rpc).toHaveBeenCalledExactlyOnceWith('get_agent_presence_batch', { p_agent_user_ids: ids })
  expect(ids.slice(1).map(id => getAgentPresenceSnapshot(id)?.error)).toEqual([
    'Agent presence batch omitted missing',
    'Agent presence is not viewable by current user',
    'Agent presence not found: not-found',
    'Unknown agent presence batch status for unknown',
    'Invalid agent presence snapshot',
  ])
})

it('a change while a read is out: that answer is drawn, the cell is still not fresh and is read again', async () => {
  const id = 'racing'
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<ReturnType<typeof response>>()
  rpc.mockImplementationOnce(() => { started.resolve(); return pending.promise })
  rpc.mockResolvedValueOnce(response({ [id]: snapshot(id, '2026-11-27T03:00:00Z', 'After the change') }))
  const unsubscribe = subscribeAgentPresence(id, vi.fn())
  try {
    await started.promise
    agentPresenceChanged([id, id])
    pending.resolve(response({ [id]: snapshot(id) }))
    await vi.waitFor(() => expect(getAgentPresenceSnapshot(id)?.payload?.modelName).toBe('After the change'))
    expect(rpc).toHaveBeenCalledTimes(2)
  } finally {
    unsubscribe()
  }
})

it("a change to an agent nobody looks at only marks it; it is read when looked at again", async () => {
  const id = 'cooled'
  rpc.mockResolvedValueOnce(response({ [id]: snapshot(id) }))
  rpc.mockResolvedValueOnce(response({ [id]: snapshot(id, '2026-11-27T02:00:00Z', 'After subscribing') }))
  const first = subscribeAgentPresence(id, vi.fn())
  await vi.waitFor(() => expect(getAgentPresenceSnapshot(id)?.source).toBe('snapshot'))
  first()
  agentPresenceChanged([id])
  await new Promise(resolve => setTimeout(resolve, AGENT_PRESENCE_EVENT_WINDOW_MS + 50))
  expect(rpc).toHaveBeenCalledOnce()

  const unsubscribe = subscribeAgentPresence(id, vi.fn())
  try {
    await vi.waitFor(() => expect(getAgentPresenceSnapshot(id)?.payload?.modelName).toBe('After subscribing'))
    expect(rpc).toHaveBeenCalledTimes(2)
  } finally {
    unsubscribe()
  }
})

it('looking again at a fresh cell reads nothing, however long ago it was read', async () => {
  vi.useFakeTimers()
  try {
    rpc.mockImplementation(echo())
    const first = subscribeAgentPresence('fresh', vi.fn())
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    expect(rpc).toHaveBeenCalledOnce()
    first()
    await vi.advanceTimersByTimeAsync(60_000)
    const again = subscribeAgentPresence('fresh', vi.fn())
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    expect(rpc).toHaveBeenCalledOnce()
    again()
  } finally { vi.useRealTimers() }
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

// @@@presence-fresh, counted: 300 agents known, 10 on screen.
it('back: exactly one batched read of the 10 on screen; scrolling to 10 others is one more; old values stay drawn meanwhile', async () => {
  vi.useFakeTimers()
  const ids = Array.from({ length: 300 }, (_, index) => `known-${index}`)
  rpc.mockImplementation(echo('2026-11-27T01:00:00Z'))
  const stop = subscribeAgentPresenceChanges('fixture-owner')
  try {
    await vi.waitFor(() => expect(bus.topic).not.toBeNull())
    // Every one of the 300 was looked at once and read (in two requests of the server's 200).
    for (const off of ids.map(id => subscribeAgentPresence(id, vi.fn()))) off()
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    expect(rpc.mock.calls.map(([, args]) => args.p_agent_user_ids.length)).toEqual([200, 100])
    const onScreen = ids.slice(0, 10).map(id => subscribeAgentPresence(id, vi.fn()))
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    rpc.mockClear()

    const answer = Promise.withResolvers<ReturnType<typeof response>>()
    rpc.mockImplementationOnce(() => answer.promise)
    bus.topic?.onSubscribed?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(rpc, 'back reads at once, not after a window').toHaveBeenCalledExactlyOnceWith('get_agent_presence_batch', { p_agent_user_ids: ids.slice(0, 10) })
    expect(getAgentPresenceSnapshot('known-0')?.payload?.modelName, 'the old value is drawn until the read answers').toBe('Fixture model')
    answer.resolve(response(Object.fromEntries(ids.slice(0, 10).map(id => [id, snapshot(id, '2026-11-27T02:00:00Z', 'After back')]))))
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    expect(getAgentPresenceSnapshot('known-0')?.payload?.modelName).toBe('After back')
    expect(rpc).toHaveBeenCalledOnce()

    for (const off of onScreen) off()
    const scrolled = ids.slice(100, 110).map(id => subscribeAgentPresence(id, vi.fn()))
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc).toHaveBeenLastCalledWith('get_agent_presence_batch', { p_agent_user_ids: ids.slice(100, 110) })
    for (const off of scrolled) off()
    // Scrolling back to the first 10: read since the return, so fresh: nothing.
    const backUp = ids.slice(0, 10).map(id => subscribeAgentPresence(id, vi.fn()))
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    expect(rpc).toHaveBeenCalledTimes(2)
    for (const off of backUp) off()
  } finally {
    stop()
    vi.useRealTimers()
  }
  expect(bus.unsubscribe).toHaveBeenCalledOnce()
})

// Presence is not in the account log: no revision says an agent went online while I was away, and on a network that blocks
// the channel the topic never stands again to say it either.
it('the app comes back while the topic does not stand: the agents on screen are read and show what they are now; while it stands nothing is read', async () => {
  vi.useFakeTimers()
  rpc.mockImplementation(echo('2026-11-27T01:00:00Z', 'Before'))
  const stop = subscribeAgentPresenceChanges('fixture-owner')
  const off = subscribeAgentPresence('shown', vi.fn())
  subscribeAgentPresence('left', vi.fn())()
  try {
    await vi.waitFor(() => expect(bus.topic).not.toBeNull())
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    rpc.mockClear()
    rpc.mockImplementation(echo('2026-11-27T02:00:00Z', 'Changed while away'))
    noteReturn()
    await vi.advanceTimersByTimeAsync(0)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('get_agent_presence_batch', { p_agent_user_ids: ['shown'] })
    expect(getAgentPresenceSnapshot('shown')?.payload?.modelName).toBe('Changed while away')

    noteChannel('gugu:user:fixture-owner:events', 'stood')
    noteReturn()
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    expect(rpc, 'a standing topic has said every change').toHaveBeenCalledOnce()
  } finally {
    noteChannel('gugu:user:fixture-owner:events', 'fell')
    forgetChannel('gugu:user:fixture-owner:events')
    off(); stop()
    vi.useRealTimers()
  }
})

it('back with 450 on screen: three requests of 200, 200 and 50, all sent in the same task', async () => {
  vi.useFakeTimers()
  const ids = Array.from({ length: 450 }, (_, index) => `wide-${index}`)
  rpc.mockImplementation(echo())
  const stop = subscribeAgentPresenceChanges('fixture-owner')
  const offs = ids.map(id => subscribeAgentPresence(id, vi.fn()))
  try {
    await vi.waitFor(() => expect(bus.topic).not.toBeNull())
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    rpc.mockClear()
    bus.topic?.onSubscribed?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(rpc.mock.calls.map(([, args]) => args.p_agent_user_ids.length)).toEqual([200, 200, 50])
    expect(rpc.mock.calls.flatMap(([, args]) => args.p_agent_user_ids)).toEqual(ids)
  } finally {
    stop()
    for (const off of offs) off()
    vi.useRealTimers()
  }
})

it('five events in one window are one read; an event for an agent nobody looks at reads nothing', async () => {
  vi.useFakeTimers()
  rpc.mockImplementation(echo())
  const stop = subscribeAgentPresenceChanges('fixture-owner')
  const offs = ['five-a', 'five-b'].map(id => subscribeAgentPresence(id, vi.fn()))
  const cooled = subscribeAgentPresence('five-cooled', vi.fn())
  try {
    await vi.waitFor(() => expect(bus.topic).not.toBeNull())
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    cooled()
    rpc.mockClear()
    for (const ids of [['five-a'], ['five-b'], ['five-a', 'five-b'], ['five-cooled'], ['five-a']]) {
      bus.topic?.deliver({ agent_user_ids: ids })
      await vi.advanceTimersByTimeAsync(40)
    }
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('get_agent_presence_batch', { p_agent_user_ids: ['five-a', 'five-b'] })
  } finally {
    stop()
    for (const off of offs) off()
    vi.useRealTimers()
  }
})

it('an unsubscribe before the topic module loads leaves no subscription behind', async () => {
  subscribeAgentPresenceChanges('fixture-owner')()
  const second = subscribeAgentPresenceChanges('fixture-owner')
  await vi.waitFor(() => expect(bus.topic).not.toBeNull())
  second()
  expect(bus.subscribes).toBe(1)
  expect(bus.unsubscribe).toHaveBeenCalledOnce()
})

// @@@read-clock: a presence read that failed on the way waits on that agent's clock; a push naming the agent meanwhile
// does not read it again, and the topic standing again clears the clock and reads at once.
it('a failed read waits on its clock: a push does not read it, the clock does, and the topic standing again reads at once', async () => {
  vi.useFakeTimers()
  try {
    rpc.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } })
    const stop = subscribeAgentPresence('clocked', () => undefined)
    const stopChanges = subscribeAgentPresenceChanges('fixture-owner')
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    expect(rpc).toHaveBeenCalledTimes(1)
    agentPresenceChanged(['clocked'])
    await vi.advanceTimersByTimeAsync(AGENT_PRESENCE_EVENT_WINDOW_MS)
    expect(rpc, 'a push does not read an agent on its clock').toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(rpc, 'the clock puts it in the window after 1 s').toHaveBeenCalledTimes(2)
    rpc.mockResolvedValue(response({ clocked: snapshot('clocked') }))
    bus.topic?.onSubscribed?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(rpc, 'the topic standing again reads at once (one batch)').toHaveBeenCalledTimes(3)
    expect(getAgentPresenceSnapshot('clocked')).toMatchObject({ source: 'snapshot', error: null })
    stopChanges(); stop()
  } finally { vi.useRealTimers() }
})
