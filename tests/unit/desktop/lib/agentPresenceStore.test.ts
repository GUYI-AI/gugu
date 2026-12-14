// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getAgentPresenceSnapshot,
  setPresenceBusContext,
  subscribeAgentPresence,
  subscribeAgentPresenceChanges,
  subscribeAgentPresenceRosters,
} from '../../../../apps/desktop/src/lib/agentPresenceStore'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
import { announceRosterChanges } from '../../../../apps/desktop/src/lib/rosterChanges'
import { freshLink } from '../../../support/freshLink'

/*
 * @@@presence-order — one cell's transitions (agentPresenceStore.ts). State: the value drawn V (revision Rv, device Dv),
 * the error drawn E (set at push count Te), the pushes applied T, the holding H asked for device Dh, at most one read out
 * asked at count Ta. Each row names the cells that pin it.
 *
 * | input | when | then | cells |
 * |---|---|---|---|
 * | pushed value r, d | r > Rv, or no V | V := it, E cleared, T += 1 | burst; change pushed while a read is out; updated_at orders nothing |
 * |  | r ≤ Rv | nothing | older value does not undo a newer one; late push of rev 4 from the old device |
 * | pushed not_found / unauthorized | always | E := it, T += 1, Te := T | removed agent's answer (not_found); unauthorized, then visible again |
 * | read value r, d | E unset or Ta ≥ Te, and r > Rv or no V | V := it, E cleared | reads every observed agent again; read answers newer than the push |
 * |  | E unset or Ta ≥ Te, r ≤ Rv | V stays, E cleared | retried at the same revision; unauthorized, then visible again; read answers the revision the push had |
 * |  | E set after it was asked (Ta < Te) | V and E stay | pushed not_found not undone; not_found pushed while a read is out (rev 9) |
 * |  | d is the device drawn after the above | H := its holding, Dh := d | push lands while a read is out (holding kept); warm move; cold cell, same device |
 * | read not_found / unauthorized / malformed | Ta = T | E := it, Te := T | settles one batched read |
 * |  | Ta < T | nothing | read answers not_found after a push of a value landed |
 * | read failed | Ta = T | E := failure; again on the clock | a read that failed is tried on the clock |
 * |  | Ta < T | E stays; again on the clock | a read that was out fails after a push landed |
 * | after each, on a desktop | Dh ≠ Dv | no read out: read once; a read out: decided when it answers | cold cell; not_found then first push; first push names another device; on a desktop… another device reads once |
 * |  | Dh = Dv | nothing | cold cell whose first read asked the very device; on a desktop… same device asks nothing |
 * | value malformed (revision not a non-negative safe integer, or none) | always | as a read or pushed result without a value | a revision that is not a non-negative safe integer |
 */

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  dataClient: { schema: () => ({ rpc }) },
}))
const ipc = vi.hoisted(() => ({ api: undefined as undefined | { invoke: ReturnType<typeof vi.fn> } }))
vi.mock('../../../../apps/desktop/src/platform/desktopIpc', () => ({ desktopIpc: () => ipc.api }))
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

/** `revision`: presence_revision, the order a value is in (updated_at orders nothing). */
function wirePresence(id: string, revision = 1, model = 'Fixture model', device = 'device-1') {
  return {
    agent_user_id: id, account_status: 'active', updated_at: '2026-11-27T01:00:00Z', presence_revision: revision, device_id: device,
    desired_status: 'online', device_status: 'online', agent_type: 'codex', model_name: model,
  }
}

function snapshot(id: string, revision?: number, model?: string, device?: string) {
  return { status: 'presence', presence: wirePresence(id, revision, model, device) }
}

function response(results: Record<string, unknown>) {
  return { data: { results }, error: null }
}

/** Answers every asked id with a presence row. */
const echo = (revision?: number, model?: string, device?: string) => async (_name: string, { p_agent_user_ids }: { p_agent_user_ids: string[] }) =>
  response(Object.fromEntries(p_agent_user_ids.map(id => [id, snapshot(id, revision, model, device)])))
const asked = () => rpc.mock.calls.map(([, args]) => args.p_agent_user_ids as string[])
/** An agent_presence_changed event: each id with what get_agent_presence_batch answers of it now. */
const pushes = (ids: readonly string[], answer: (id: string) => unknown = id => snapshot(id, 2, 'Pushed')) =>
  bus.topic!.deliver({ agent_user_ids: ids, presences: Object.fromEntries(ids.map(id => [id, answer(id)])) })
const says = (...ids: string[]) => pushes(ids)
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
  ipc.api = undefined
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

it('a change pushed while a read is out: its value is drawn, the older answer does not undo it, and nothing more is read', async () => {
  const id = 'racing'
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<ReturnType<typeof response>>()
  rpc.mockImplementationOnce(() => { started.resolve(); return pending.promise })
  const stop = await listening(), away = look([id])
  try {
    await started.promise
    pushes([id], () => snapshot(id, 3, 'After the change'))
    expect(getAgentPresenceSnapshot(id)?.payload?.modelName).toBe('After the change')
    pending.resolve(response({ [id]: snapshot(id) }))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(getAgentPresenceSnapshot(id)?.payload?.modelName).toBe('After the change')
    expect(rpc).toHaveBeenCalledOnce()
  } finally { away(); stop() }
})

describe('read only while looked at and not fresh', () => {
  beforeEach(() => { vi.useFakeTimers(); rpc.mockImplementation(echo()) })
  afterEach(() => vi.useRealTimers())
  const pass = (ms = 10) => vi.advanceTimersByTimeAsync(ms)

  it('looked at again: nothing, however long ago it was read; changed meanwhile: once', async () => {
    const stop = await listening()
    look(['one'])(); await pass()
    expect(asked()).toEqual([['one']])
    await pass(3_600_000)
    look(['one'])(); await pass()
    expect(asked()).toHaveLength(1)
    says('one'); await pass()
    expect(getAgentPresenceSnapshot('one')?.payload?.modelName, 'a push carries its value: nobody looks at it, it is drawn').toBe('Pushed')
    look(['one'])(); await pass()
    expect(asked()).toEqual([['one']])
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
    answer.resolve(response(Object.fromEntries(known.slice(0, 10).map(id => [id, snapshot(id, 2, 'After back')]))))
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

describe('a push carries each agent\'s value (@@@presence-pushed)', () => {
  beforeEach(() => { vi.useFakeTimers(); rpc.mockImplementation(echo()) })
  afterEach(() => vi.useRealTimers())

  it('a burst is drawn from its values, with no read; one agent never looked at is not kept; a malformed event is dropped whole', async () => {
    const ids = Array.from({ length: 300 }, (_, index) => `burst-${index}`)
    const away = look(ids), stop = await listening()
    await vi.runAllTimersAsync()
    rpc.mockClear()
    // Events of at most 50 ids, each id in three adjacent events (realtime's own `id` field is not read).
    for (let round = 0; round < 3; round++) {
      for (let first = 0; first < ids.length; first += 50) {
        const part = ids.slice(first, first + 50)
        bus.topic!.deliver({ agent_user_ids: part, presences: Object.fromEntries(part.map(id => [id, snapshot(id, 2, 'Changed')])), id: round })
      }
    }
    pushes(['never-observed'])
    bus.topic!.deliver({ agent_user_ids: ['burst-0'] })
    bus.topic!.deliver({ agent_user_ids: ['burst-1', 'burst-2'], presences: { 'burst-1': snapshot('burst-1', 5, 'Dropped') } })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(rpc).not.toHaveBeenCalled()
    expect(ids.map(id => getAgentPresenceSnapshot(id)?.payload?.modelName)).toEqual(ids.map(() => 'Changed'))
    expect(getAgentPresenceSnapshot('never-observed')).toBeNull()
    away(); stop()
  })

  it('an older value does not undo a newer one; a removed agent\'s answer is drawn as the read\'s is', async () => {
    const away = look(['ordered', 'gone']), stop = await listening()
    await vi.runAllTimersAsync()
    pushes(['ordered'], id => snapshot(id, 4, 'Newer'))
    pushes(['ordered'], id => snapshot(id, 3, 'Older'))
    pushes(['gone'], () => ({ status: 'not_found' }))
    expect(getAgentPresenceSnapshot('ordered')?.payload?.modelName).toBe('Newer')
    expect(getAgentPresenceSnapshot('gone')?.error).toBe('Agent presence not found: gone')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked()).toEqual([['ordered', 'gone']])
    away(); stop()
  })

  // A read out when a push lands: what it says of the agent is older than the push, what it says of this computer's
  // holding is not (it was asked of this computer just now).
  const readOut = async (id: string, holding: string) => {
    const answer = Promise.withResolvers<ReturnType<typeof response>>()
    rpc.mockImplementationOnce(() => answer.promise)
    ipc.api!.invoke.mockImplementation(async (_channel: string, agents: Array<{ agentUserId: string }>) => Object.fromEntries(agents.map(agent => [agent.agentUserId, holding])))
    bus.topic!.onSubscribed!(); await vi.advanceTimersByTimeAsync(0) // its channel stood again: what is looked at is read
    const ids = rpc.mock.calls.at(-1)![1].p_agent_user_ids as string[]
    expect(ids).toContain(id)
    return (value: unknown) => answer.resolve(response(Object.fromEntries(ids.map(other => [other, other === id ? value : snapshot(other)]))))
  }
  const holdingIpc = (holding: string) => ({ invoke: vi.fn(async (_channel: string, agents: Array<{ agentUserId: string }>) => Object.fromEntries(agents.map(agent => [agent.agentUserId, holding]))) })

  it('a push lands while a read is out: its older state is dropped, the holding it read is kept', async () => {
    ipc.api = { invoke: vi.fn(async () => ({ holding: 'held', control: 'unheld' })) }
    const away = look(['holding', 'control']), stop = await listening()
    await vi.runAllTimersAsync()
    const held = getAgentPresenceSnapshot('holding')!.status, unheld = getAgentPresenceSnapshot('control')!.status
    expect(unheld, 'a cell read unheld shows otherwise').not.toBe(held)
    const answer = await readOut('holding', 'unheld')
    pushes(['holding'], id => snapshot(id, 3, 'Pushed'))
    answer(snapshot('holding', 2, 'Older read'))
    await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('holding')).toMatchObject({ status: unheld, payload: { modelName: 'Pushed' } })
    away(); stop()
  })

  it('a pushed not_found is not undone by the older answer of a read that was out', async () => {
    ipc.api = holdingIpc('held')
    const away = look(['deleted']), stop = await listening()
    await vi.runAllTimersAsync()
    const answer = await readOut('deleted', 'held')
    pushes(['deleted'], () => ({ status: 'not_found' }))
    answer(snapshot('deleted', 2, 'Older read'))
    await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('deleted')?.error).toBe('Agent presence not found: deleted')
    away(); stop()
  })

  it('a read that was out fails after a push landed: the pushed value stays drawn with no error, and the read goes again on the clock', async () => {
    ipc.api = holdingIpc('held')
    const away = look(['failing-out']), stop = await listening()
    await vi.runAllTimersAsync()
    const failed = Promise.withResolvers<unknown>()
    rpc.mockImplementationOnce(() => failed.promise)
    bus.topic!.onSubscribed!(); await vi.advanceTimersByTimeAsync(0)
    const before = rpc.mock.calls.length
    pushes(['failing-out'], id => snapshot(id, 3, 'Pushed'))
    failed.resolve({ data: null, error: { message: 'Failed to fetch' } })
    await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('failing-out')).toMatchObject({ error: null, payload: { modelName: 'Pushed' } })
    await vi.advanceTimersByTimeAsync(1_100)
    expect(rpc.mock.calls.length).toBeGreaterThan(before)
    away(); stop()
  })

  it('a read that was out answers newer than the push that landed meanwhile: the newer read wins', async () => {
    ipc.api = holdingIpc('held')
    const away = look(['newer-read']), stop = await listening()
    await vi.runAllTimersAsync()
    const answer = await readOut('newer-read', 'held')
    pushes(['newer-read'], id => snapshot(id, 5, 'Pushed rev 5'))
    answer(snapshot('newer-read', 6, 'Read rev 6'))
    await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('newer-read')?.payload?.modelName).toBe('Read rev 6')
    away(); stop()
  })

  it('a read that was out answers the revision the push that landed meanwhile had: what is drawn stays', async () => {
    ipc.api = holdingIpc('held')
    const away = look(['same-revision']), stop = await listening()
    await vi.runAllTimersAsync()
    const answer = await readOut('same-revision', 'held')
    pushes(['same-revision'], id => snapshot(id, 5, 'Pushed rev 5'))
    answer(snapshot('same-revision', 5, 'Read rev 5'))
    await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('same-revision')?.payload?.modelName).toBe('Pushed rev 5')
    away(); stop()
  })

  it('updated_at orders nothing: a later push with an older updated_at but a greater revision is drawn', async () => {
    const away = look(['clockless']), stop = await listening()
    await vi.runAllTimersAsync()
    pushes(['clockless'], id => ({ status: 'presence', presence: { ...wirePresence(id, 2, 'Greater revision'), updated_at: '2026-11-26T00:00:00Z' } }))
    expect(getAgentPresenceSnapshot('clockless')?.payload?.modelName).toBe('Greater revision')
    away(); stop()
  })

  it('a revision that is not a non-negative safe integer makes the value malformed', async () => {
    const away = look(['bad-revision', 'no-revision']), stop = await listening()
    await vi.runAllTimersAsync()
    pushes(['bad-revision', 'no-revision'], id => id === 'bad-revision'
      ? { status: 'presence', presence: { ...wirePresence(id, 2), presence_revision: 2 ** 53 } }
      : { status: 'presence', presence: { ...wirePresence(id, 2), presence_revision: undefined } })
    expect(getAgentPresenceSnapshot('bad-revision')?.error).toBe('Invalid agent presence snapshot')
    expect(getAgentPresenceSnapshot('no-revision')?.error).toBe('Invalid agent presence snapshot')
    away(); stop()
  })

  it('a read that was out answers not_found after a push of a value landed: no error is drawn over the newer value', async () => {
    ipc.api = holdingIpc('held')
    const away = look(['missing-late']), stop = await listening()
    await vi.runAllTimersAsync()
    const answer = await readOut('missing-late', 'held')
    pushes(['missing-late'], id => snapshot(id, 3, 'Pushed'))
    answer({ status: 'not_found' })
    await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('missing-late')).toMatchObject({ error: null, payload: { modelName: 'Pushed' } })
    away(); stop()
  })

  it('a late push of rev 4 from the old device is ordered first: it neither clears the holding nor reads', async () => {
    ipc.api = { invoke: vi.fn(async () => ({ 'old-push': 'unheld' })) }
    rpc.mockImplementation(echo(5))
    const away = look(['old-push']), stop = await listening()
    await vi.runAllTimersAsync()
    const unheld = getAgentPresenceSnapshot('old-push')!.status
    const reads = rpc.mock.calls.length
    pushes(['old-push'], id => snapshot(id, 4, 'Older, elsewhere', 'device-2')) // the old device's rev 4, late
    await vi.advanceTimersByTimeAsync(1_000)
    expect(rpc.mock.calls.length).toBe(reads)
    expect(getAgentPresenceSnapshot('old-push')).toMatchObject({ status: unheld, payload: { modelName: 'Fixture model' } })
    away(); stop()
  })

  it('a warm move to this computer: a second push while its holding is being read does not lose that holding', async () => {
    ipc.api = holdingIpc('held')
    const away = look(['warm', 'warm-control']), stop = await listening()
    await vi.runAllTimersAsync()
    ipc.api.invoke.mockImplementation(async () => ({ 'warm-control': 'unheld' }))
    pushes(['warm-control'], id => snapshot(id, 2, 'Moved', 'device-2'))
    rpc.mockImplementation(echo(2, 'Moved', 'device-2'))
    await vi.runAllTimersAsync()
    const unheld = getAgentPresenceSnapshot('warm-control')!.status
    const answer = Promise.withResolvers<ReturnType<typeof response>>()
    rpc.mockImplementationOnce(() => answer.promise)
    ipc.api.invoke.mockImplementation(async () => ({ warm: 'unheld' }))
    pushes(['warm'], id => snapshot(id, 2, 'Moved here', 'device-2')) // a new device: read
    await vi.advanceTimersByTimeAsync(0)
    expect(rpc.mock.calls.at(-1)?.[1].p_agent_user_ids).toContain('warm')
    pushes(['warm'], id => snapshot(id, 3, 'Working here', 'device-2'))
    answer.resolve(response({ warm: snapshot('warm', 2, 'Moved here', 'device-2') }))
    await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('warm')).toMatchObject({ status: unheld, payload: { modelName: 'Working here' } })
    away(); stop()
  })

  it('the first push names another device than the read that is out asked for: that device is asked once after it', async () => {
    ipc.api = holdingIpc('held')
    const away = look(['other-device']), stop = await listening()
    await vi.runAllTimersAsync()
    const answer = await readOut('other-device', 'held')
    pushes(['other-device'], id => snapshot(id, 3, 'Elsewhere now', 'device-2'))
    rpc.mockImplementation(echo(3, 'Elsewhere now', 'device-2'))
    answer(snapshot('other-device', 2, 'Older read'))
    await vi.advanceTimersByTimeAsync(10)
    const asked = ipc.api.invoke.mock.calls.map(([, agents]) => (agents as Array<{ agentUserId: string; deviceId: string }>).find(agent => agent.agentUserId === 'other-device')?.deviceId)
    expect(asked.at(-1), 'its holding asked for the device it is on now').toBe('device-2')
    away(); stop()
  })

  // A cold cell: its first read is still out when the first push lands.
  const firstReadOut = async (id: string) => {
    const answer = Promise.withResolvers<ReturnType<typeof response>>()
    rpc.mockImplementationOnce(() => answer.promise)
    const away = look([id])
    await vi.advanceTimersByTimeAsync(0)
    expect(rpc.mock.calls.at(-1)?.[1].p_agent_user_ids).toContain(id)
    return { away, answer: (value: unknown) => answer.resolve(response({ [id]: value })) }
  }
  const running = (id: string, revision: number, device: string) => ({ status: 'presence', presence: { ...wirePresence(id, revision, 'Running', device), activity_status: 'running' } })
  const holdingAsked = (id: string) => ipc.api!.invoke.mock.calls.flatMap(([, agents]) =>
    (agents as Array<{ agentUserId: string; deviceId: string }>).filter(agent => agent.agentUserId === id).map(agent => agent.deviceId))

  it('a cold cell: its first read is out, a push from this computer lands, the read answers another computer: this computer is asked once', async () => {
    ipc.api = { invoke: vi.fn(async (_channel: string, agents: Array<{ agentUserId: string; deviceId: string }>) =>
      Object.fromEntries(agents.map(agent => [agent.agentUserId, agent.deviceId === 'this-computer' ? 'unheld' : 'held']))) }
    const stop = await listening(), { away, answer } = await firstReadOut('cold')
    rpc.mockImplementation(async () => response({ cold: running('cold', 5, 'this-computer') }))
    pushes(['cold'], id => running(id, 5, 'this-computer'))
    answer(running('cold', 4, 'other-computer'))
    await vi.advanceTimersByTimeAsync(10)
    expect(holdingAsked('cold')).toEqual(['other-computer', 'this-computer'])
    expect(getAgentPresenceSnapshot('cold')?.status, 'this computer does not hold it: not drawn as working').not.toBe('working')
    away(); stop()
  })

  it('a cold cell whose first read asked the very device the push names: no read more', async () => {
    ipc.api = holdingIpc('held')
    const stop = await listening(), { away, answer } = await firstReadOut('cold-same')
    const reads = rpc.mock.calls.length
    pushes(['cold-same'], id => running(id, 5, 'this-computer'))
    answer(running('cold-same', 5, 'this-computer'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(rpc.mock.calls.length).toBe(reads)
    expect(holdingAsked('cold-same')).toEqual(['this-computer'])
    expect(getAgentPresenceSnapshot('cold-same')?.status, 'held: working').toBe('working')
    away(); stop()
  })

  it('a first read answers not_found, then the first push names this computer: its holding is asked', async () => {
    ipc.api = holdingIpc('unheld')
    rpc.mockImplementation(async (_name: string, { p_agent_user_ids }: { p_agent_user_ids: string[] }) =>
      response(Object.fromEntries(p_agent_user_ids.map(id => [id, id === 'found-later' && !getAgentPresenceSnapshot(id)?.payload ? { status: 'not_found' } : snapshot(id, 5, 'Here', 'this-computer')]))))
    const away = look(['found-later']), stop = await listening()
    await vi.runAllTimersAsync()
    expect(getAgentPresenceSnapshot('found-later')?.error).toBe('Agent presence not found: found-later')
    pushes(['found-later'], id => snapshot(id, 5, 'Here', 'this-computer'))
    await vi.advanceTimersByTimeAsync(10)
    expect(holdingAsked('found-later')).toEqual(['this-computer'])
    away(); stop()
  })

  it('a failed read retried at the same revision clears the error and keeps the value; later seat changes read nothing more', async () => {
    ipc.api = holdingIpc('held')
    rpc.mockImplementation(echo(7, 'Rev 7'))
    const roster = subscribeAgentPresenceRosters('fixture-owner')
    const away = look(['retried']), stop = await listening()
    await vi.runAllTimersAsync()
    rpc.mockImplementationOnce(async () => ({ data: null, error: { message: 'Failed to fetch' } }))
    bus.topic!.onSubscribed!(); await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('retried')?.error).toBe('Failed to fetch')
    await vi.advanceTimersByTimeAsync(1_100) // the retry answers rev 7 again
    expect(getAgentPresenceSnapshot('retried')).toMatchObject({ error: null, payload: { modelName: 'Rev 7' } })
    const reads = rpc.mock.calls.length
    for (let i = 0; i < 3; i++) { announceRosterChanges('fixture-owner', [{ chatId: 'g', memberId: null, left: false }]); await vi.advanceTimersByTimeAsync(10) }
    expect(rpc.mock.calls.length, 'no error left to read again for').toBe(reads)
    away(); stop(); roster()
  })

  it('unauthorized, then visible again at the same revision (a seat taken back): the error clears and the value is drawn', async () => {
    rpc.mockImplementation(echo(9, 'Rev 9'))
    const roster = subscribeAgentPresenceRosters('fixture-owner')
    const away = look(['regained']), stop = await listening()
    await vi.runAllTimersAsync()
    pushes(['regained'], () => ({ status: 'unauthorized' }))
    expect(getAgentPresenceSnapshot('regained')?.error).toBe('Agent presence is not viewable by current user')
    announceRosterChanges('fixture-owner', [{ chatId: 'g', memberId: 'regained', left: false }]); await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('regained')).toMatchObject({ error: null, payload: { modelName: 'Rev 9' } })
    away(); stop(); roster()
  })

  it('not_found pushed while a read is out: that read\'s rev 9 is not drawn; a read asked after it is', async () => {
    ipc.api = holdingIpc('held')
    rpc.mockImplementation(echo(4))
    const away = look(['reappears']), stop = await listening()
    await vi.runAllTimersAsync()
    const answer = await readOut('reappears', 'held')
    pushes(['reappears'], () => ({ status: 'not_found' }))
    answer(snapshot('reappears', 9, 'Read before the deletion'))
    await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('reappears')?.error).toBe('Agent presence not found: reappears')
    rpc.mockImplementation(echo(9, 'Read after it'))
    bus.topic!.onSubscribed!(); await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('reappears')).toMatchObject({ error: null, payload: { modelName: 'Read after it' } })
    away(); stop()
  })

  it('a pushed removal is not undone by the older answer of a read that was out', async () => {
    ipc.api = holdingIpc('held')
    const away = look(['removed']), stop = await listening()
    await vi.runAllTimersAsync()
    const answer = await readOut('removed', 'held')
    pushes(['removed'], id => ({ status: 'presence', presence: { ...wirePresence(id, 3), account_status: 'removed' } }))
    answer(snapshot('removed', 2, 'Older read'))
    await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('removed')?.payload?.accountStatus).toBe('removed')
    away(); stop()
  })

  it('on a desktop, whether it holds the agent is asked by its read: a value from the same device asks nothing, one from another device reads once', async () => {
    ipc.api = { invoke: vi.fn(async (_channel: string, agents: Array<{ agentUserId: string }>) => Object.fromEntries(agents.map(agent => [agent.agentUserId, 'held']))) }
    const away = look(['moving']), stop = await listening()
    await vi.runAllTimersAsync()
    expect(asked()).toEqual([['moving']])
    expect(ipc.api.invoke).toHaveBeenCalledOnce()
    pushes(['moving'], id => snapshot(id, 2, 'Same device'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(getAgentPresenceSnapshot('moving')?.payload?.modelName).toBe('Same device')
    expect(asked()).toHaveLength(1)
    expect(ipc.api.invoke).toHaveBeenCalledOnce()
    rpc.mockImplementation(echo(3, 'Read on the other device', 'device-2'))
    pushes(['moving'], id => snapshot(id, 3, 'Other device', 'device-2'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked()).toEqual([['moving'], ['moving']])
    expect(ipc.api.invoke).toHaveBeenCalledTimes(2)
    away(); stop()
  })
})

it('reads every observed agent again whenever the topic is (re)subscribed', async () => {
  const id = 'resubscribed'
  rpc.mockResolvedValueOnce(response({ [id]: snapshot(id) }))
  rpc.mockResolvedValueOnce(response({ [id]: snapshot(id, 2, 'Changed while away') }))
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
