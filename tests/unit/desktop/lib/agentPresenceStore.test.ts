// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getAgentPresenceSnapshot,
  setLocalAgentStatus,
  setPresenceBusContext,
  subscribeAgentPresence,
  subscribeAgentPresenceChanges,
  subscribeAgentPresenceRosters,
} from '../../../../apps/desktop/src/lib/agentPresenceStore'
import { requests } from '../../../../apps/desktop/src/lib/connection/clock'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
import { announceRosterChanges } from '../../../../apps/desktop/src/lib/rosterChanges'
import { freshLink } from '../../../support/freshLink'

/*
 * @@@presence-order — one cell's transitions (agentPresenceStore.ts). State: the value drawn V (revision Rv, device Dv),
 * the error drawn E, the pushes applied T, at most one read out asked at count Ta, the greatest value held back Hb. The holding side has its own order
 * (@@@presence-stay): a stay S is one unbroken spell on one drawn device and one local binding; the holding H learned in
 * stay Sh; a holding read sent in stay Sa. A read is current when no error is drawn, or Ta = T (while E is drawn every
 * counted push cleared or replaced it, so Ta = T is "asked no earlier than E"). Each row names the cells that pin it.
 *
 * | input | when | then | cells |
 * |---|---|---|---|
 * | pushed value r, d | r > Rv, or no V; no read's terminal answer drawn | V := it, E cleared, T += 1 | burst; change pushed while a read is out; updated_at orders nothing |
|  | r > max(Rv, Hb), a read's terminal answer drawn (@@@presence-cross) | not drawn, Hb := r, not fresh: one read confirms | warm offline/4… 3 reads; the confirming read finds it visible; first read not_found, then a push on this computer |
|  | r ≤ max(Rv, Hb), that answer drawn | nothing | warm offline/4 (the same push again starts no read); cold… 2 reads |
 * |  | r ≤ Rv | nothing | older value does not undo a newer one; late push of rev 4 from the old device; late rev 2 push (Edit stays) |
 * | pushed not_found / unauthorized | always | E := it, T += 1; over a value a read drew, not fresh: one read confirms | removed agent's answer (not_found, one read); unauthorized, then visible again |
 * | read value r, d | r < Hb, a value held back while it was out (@@@presence-cross) | nothing; the read owed for it confirms | denied, rev 5 held and confirmed, rev 6 held while it is out |
|  | current, r > Rv or no V | V := it, E cleared | reads every observed agent again; read answers newer than the push |
 * |  | current, r = Rv, its own generation (nothing pushed, made not fresh or answered since it was asked) | V := it (what changes without a revision), E cleared | Read pushed at rev 2… Edit is drawn; retried at the same revision; unauthorized, then visible again; two answers at the same revision (the later) |
 * |  | current, r = Rv, an older generation | V stays, E cleared | read asked before the push of rev 2 (dropped, no read more); two answers at the same revision (the first) |
 * |  | current, r < Rv | V stays, E cleared | change pushed while a read is out (the read's older answer) |
 * |  | not current (a terminal push landed since) | V and E stay, not fresh: one read confirms | pushed not_found not undone (one read); not_found pushed while a read is out (rev 9) |
 * |  | d is the device drawn after the above, and S unchanged since its holding was asked (this answer may begin the next) | H := its holding, Sh := S | push lands while a read is out (holding kept); warm move; cold cell, same device |
 * |  | S changed since its holding was asked | H not taken | a local session binds / unbinds while its holding is being asked |
 * | drawn device becomes another (read or push, away and back too); local binding changes | always | S += 1 (H not drawn until learned again) | moved to B (asked)… back to B; a local session binds / unbinds |
 * | read not_found / unauthorized / malformed | Ta = T | E := it | settles one batched read |
 * |  | Ta < T, the last push a value (@@@presence-cross) | V, E as drawn when it was asked, then E := it; Hb := the withdrawn r; not fresh: one read confirms | read answers not_found after a push of a value landed; cold… 2 reads |
|  | Ta < T, the last push terminal | nothing | moved, then not_found with its push late |
 * | read failed | Ta = T | E := failure; again on the clock | a read that failed is tried on the clock |
 * |  | Ta < T | E stays; again on the clock | a read that was out fails after a push landed |
 * | after each, on a desktop | Sh ≠ S, Sa ≠ S | Sa := S, then no read out: read once; a read out: decided when it answers | cold cell; not_found then first push; first push names another device; on a desktop… another device reads once; moved to B… back to B |
 * |  | Sh = S, or Sa = S | nothing | cold cell whose first read asked the very device; moved, every read not_found (one read) |
 * | value malformed (revision not a non-negative safe integer, or none) | always | as a read or pushed result without a value | a revision that is not a non-negative safe integer |
 *
 * Rules that read, and what ends each (a rule still true after its read answers would be a loop):
 * | rule | reads when | ends when | cells (count reads) |
 * |---|---|---|---|
 * | looked at | somebody looks at a cell not fresh | its read answers: fresh (readOf = stale) | looked at again: nothing |
 * | channel stood again | each looked-at cell, once | each read answers | the channel stands again: one batch |
 * | seat change | cells drawing an error (all, when no member is named) | each read answers | somebody takes a seat; retried at the same revision (later seat changes read nothing more) |
 * | changed while read | something made the cell not fresh while its read was out | a read answers with nothing changed meanwhile | change pushed while a read is out |
 * | holding owed (`owe`) | a desktop cell's holding was not learned in this stay | once per stay (`askedIn`), whatever it answers; a new stay each time the drawn device becomes another (by a read or a push, away and back too) or the local binding changes | cold cell (+1 read in 60 s); moved, every read not_found (+1, the next request stalled); its read fails (+2) |
 * | failed read | the read did not answer | its first answer; retried at 1, 2, 5, 10, 30 s (`requests`), brought forward only by the link coming back | a read that failed is tried on the clock; its read fails |
| crossed (@@@presence-cross) | a value and a terminal answer cross between a read and a push | the confirming read's answer, whatever it says; the same pushes again are held back (r ≤ Hb) and read nothing | warm offline/4… 3 reads; cold… 2 reads; removed agent's answer; pushed not_found not undone |
| told a failure (@@@presence-failed) | a listener told the failure looks again (the last leaves and comes back without a link), clears the clock, or the clock never says it waits | never: a failed read asks nothing from its own answer (no `owe`, no "changed while read"), and its cell stays out while the failure is told | keeps failing: the same key on the real clock (0, 1,001, 3,002 ms); the three at time zero (one read each) |
 *
 * The cases at the end run a coherent server through scripted steps (commits, late pushes, silent changes, the channel
 * standing again, failures, a binding changing while a holding is asked) on desktop and web; each cell must come to rest
 * and draw what a cell read from nothing draws from the same final facts.
 *
 * Why only the read's own generation at an equal revision: a revision N says the snapshot holds the commit that published
 * N, or later; two answers at N are not ordered (a later row can hold an earlier observation time). A cell has one read out
 * at a time; one asked after everything since applied is what the database says now. A greater revision proves a later
 * commit whatever the generation; a late push of N is not greater and undoes nothing.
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

  // @@@presence-failed: a failure asks nothing from its own answer; only the clock's turn reads again.
  describe('a read that keeps failing goes on the clock\'s turns only', () => {
    const readAt: number[] = []
    beforeEach(() => {
      readAt.length = 0
      // Past 20 reads it never answers: a store that reads again at once fails these cells instead of running out of heap.
      rpc.mockReset().mockImplementation(() => readAt.push(Date.now()) > 20 ? new Promise(() => {})
        : Promise.resolve({ data: null, error: { message: 'Failed to fetch' } }))
    })
    afterEach(() => vi.restoreAllMocks())
    /** `told` runs inside the notification of each failed read, once per read; `again` stops looking and looks again. */
    const zeroTime = async (told: (again: () => void) => void) => {
      const start = Date.now()
      let off = () => {}, toldOf = 0
      const look = () => { off(); off = subscribeAgentPresence('failing', listener) }
      const listener = (state: { error: string | null }) => { if (state.error && toldOf < readAt.length) { toldOf = readAt.length; told(look) } }
      look()
      try {
        await pass(500)
        expect(readAt.map(at => at - start), 'one read at time zero, nothing more before the clock\'s turn').toEqual([0])
      } finally { off() }
    }

    it('the same key on the real clock: read at 0, 1,001 and 3,002 ms', async () => {
      const stop = await listening(), start = Date.now()
      const off = look(['failing']); await pass(4_000)
      expect(readAt.map(at => at - start)).toEqual([0, 1_001, 3_002])
      off(); stop()
    })

    it('the clock is cleared while the failure is told', () => zeroTime(() => requests.clear()))

    it('without a link, the last listener leaves and looks again while the failure is told', () => {
      link.os(false)
      return zeroTime(again => again())
    })

    it('a clock that never says it waits', () => {
      vi.spyOn(requests, 'waiting').mockReturnValue(false)
      return zeroTime(() => {})
    })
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
    rpc.mockResolvedValue(response({ gone: { status: 'not_found' } }))
    pushes(['gone'], () => ({ status: 'not_found' }))
    expect(getAgentPresenceSnapshot('ordered')?.payload?.modelName).toBe('Newer')
    expect(getAgentPresenceSnapshot('gone')?.error).toBe('Agent presence not found: gone')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(asked(), 'a bare not_found crossing a value a read drew is confirmed by one read (@@@presence-cross)').toEqual([['ordered', 'gone'], ['gone']])
    expect(getAgentPresenceSnapshot('gone')?.error).toBe('Agent presence not found: gone')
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
    rpc.mockResolvedValue(response({ deleted: { status: 'not_found' } })) // as the database says now
    const reads = rpc.mock.calls.length
    answer(snapshot('deleted', 2, 'Older read'))
    await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('deleted')?.error).toBe('Agent presence not found: deleted')
    expect(rpc.mock.calls.length, 'the value crossed a terminal push: one read confirms it').toBe(reads + 1)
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

  // Recent actions change with no revision (the 30 s trailing report pushes nothing): a current read at the drawn revision
  // brings them, a late push of that revision does not take them back.
  const acting = (id: string, revision: number, actions: string[]) => ({ status: 'presence', presence: { ...wirePresence(id, revision), recent_actions: actions } })

  it('Read pushed at rev 2, its channel stands again, the read answers rev 2 with Edit: Edit is drawn', async () => {
    rpc.mockImplementation(echo(1))
    const away = look(['acting']), stop = await listening()
    await vi.runAllTimersAsync()
    pushes(['acting'], id => acting(id, 2, ['Read']))
    rpc.mockImplementation(async () => response({ acting: acting('acting', 2, ['Read', 'Edit']) }))
    bus.topic!.onSubscribed!(); await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('acting')?.payload?.recentActions).toEqual(['Read', 'Edit'])
    pushes(['acting'], id => acting(id, 2, ['Read'])) // the rev 2 push, late
    expect(getAgentPresenceSnapshot('acting')?.payload?.recentActions, 'a late push of the same revision undoes nothing').toEqual(['Read', 'Edit'])
    away(); stop()
  })

  it('a read asked before the push of rev 2 landed answers rev 2: of an older generation, it is dropped', async () => {
    ipc.api = holdingIpc('held')
    rpc.mockImplementation(echo(1))
    const away = look(['asked-before']), stop = await listening()
    await vi.runAllTimersAsync()
    const answer = await readOut('asked-before', 'held')
    pushes(['asked-before'], id => acting(id, 2, ['Read']))
    const reads = rpc.mock.calls.length
    answer(acting('asked-before', 2, ['Read', 'Edit']))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getAgentPresenceSnapshot('asked-before')?.payload?.recentActions, 'two answers at rev 2 are not ordered: the pushed one stays').toEqual(['Read'])
    expect(rpc.mock.calls.length, 'nothing made it not fresh: no read more').toBe(reads)
    away(); stop()
  })

  it('two answers at the same revision: the one asked later is drawn, even where its fields look older', async () => {
    ipc.api = holdingIpc('held')
    rpc.mockImplementation(echo(1))
    const away = look(['two-answers']), stop = await listening()
    await vi.runAllTimersAsync()
    pushes(['two-answers'], id => acting(id, 2, ['Glob']))
    const first = await readOut('two-answers', 'held')
    bus.topic!.onSubscribed!(); await vi.advanceTimersByTimeAsync(0) // made not fresh while the first is out
    rpc.mockImplementation(async () => response({ 'two-answers': acting('two-answers', 2, ['Read']) }))
    first(acting('two-answers', 2, ['Read', 'Edit']))
    await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('two-answers')?.payload?.recentActions, 'the read asked after it is the database now').toEqual(['Read'])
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

  it('a read that was out answers not_found after a push of a value landed: the answer is drawn over what was drawn when asked, and one read confirms it', async () => {
    ipc.api = holdingIpc('held')
    const away = look(['missing-late']), stop = await listening()
    await vi.runAllTimersAsync()
    const answer = await readOut('missing-late', 'held')
    pushes(['missing-late'], id => snapshot(id, 3, 'Pushed'))
    expect(getAgentPresenceSnapshot('missing-late')?.payload?.modelName).toBe('Pushed')
    rpc.mockResolvedValue(response({ 'missing-late': { status: 'not_found' } }))
    const reads = rpc.mock.calls.length
    answer({ status: 'not_found' })
    await vi.advanceTimersByTimeAsync(10)
    // @@@presence-cross: unordered; what was drawn when it was asked comes back with the answer, and one read confirms it.
    expect(getAgentPresenceSnapshot('missing-late')).toMatchObject({ error: 'Agent presence not found: missing-late', payload: { modelName: 'Fixture model' } })
    expect(rpc.mock.calls.length).toBe(reads + 1)
    pushes(['missing-late'], id => snapshot(id, 3, 'Pushed')); await vi.advanceTimersByTimeAsync(10)
    expect(rpc.mock.calls.length, 'the same push again starts nothing').toBe(reads + 1)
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
    const reads = rpc.mock.calls.length
    answer(running('cold', 4, 'other-computer'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(rpc.mock.calls.length, 'one read more, for this computer, and no other').toBe(reads + 1)
    expect(holdingAsked('cold')).toEqual(['other-computer', 'this-computer'])
    expect(getAgentPresenceSnapshot('cold')?.status, 'this computer does not hold it: not drawn as working').not.toBe('working')
    away(); stop()
  })

  it('a first read that answers running on a device this computer does not hold notifies once: its subscriber never sees working', async () => {
    ipc.api = { invoke: vi.fn(async () => ({ 'never-working': 'unheld' })) }
    rpc.mockImplementation(async () => response({ 'never-working': running('never-working', 1, 'this-computer') }))
    const seen: string[] = []
    const stop = await listening(), off = subscribeAgentPresence('never-working', state => seen.push(state.status))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(seen.filter(status => status !== 'pending'), 'one notification with what is true').toHaveLength(1)
    expect(seen).not.toContain('working')
    off(); stop()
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

  it('moved to a new device, and every read answers not_found: its holding is asked by one read, not again', async () => {
    ipc.api = holdingIpc('held')
    rpc.mockImplementation(echo(1))
    const away = look(['moved-gone']), stop = await listening()
    await vi.runAllTimersAsync()
    const reads = rpc.mock.calls.length
    rpc.mockImplementationOnce(async () => response({ 'moved-gone': { status: 'not_found' } }))
    rpc.mockImplementation(() => new Promise(() => undefined)) // any request more is not expected: held, and counted
    pushes(['moved-gone'], id => snapshot(id, 2, 'Moved', 'device-2'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(rpc.mock.calls.length).toBe(reads + 1)
    away(); stop()
  })

  it('moved to B (asked), its channel stands again and the read says A, then a push moves it back to B: B is asked again, once', async () => {
    ipc.api = { invoke: vi.fn(async (_c: string, agents: Array<{ agentUserId: string; deviceId: string }>) =>
      Object.fromEntries(agents.map(agent => [agent.agentUserId, agent.deviceId === 'device-b' ? 'unheld' : 'held']))) }
    rpc.mockImplementation(async () => response({ 'back-to-b': running('back-to-b', 1, 'device-a') }))
    const away = look(['back-to-b']), stop = await listening()
    await vi.runAllTimersAsync()
    rpc.mockImplementation(async () => response({ 'back-to-b': running('back-to-b', 2, 'device-b') }))
    pushes(['back-to-b'], id => running(id, 2, 'device-b'))
    await vi.advanceTimersByTimeAsync(10)
    rpc.mockImplementation(async () => response({ 'back-to-b': running('back-to-b', 3, 'device-a') }))
    bus.topic!.onSubscribed!(); await vi.advanceTimersByTimeAsync(10)
    const reads = rpc.mock.calls.length
    rpc.mockImplementationOnce(async () => response({ 'back-to-b': running('back-to-b', 4, 'device-b') }))
    rpc.mockImplementation(() => new Promise(() => undefined)) // a second ask is not expected: held, and counted
    pushes(['back-to-b'], id => running(id, 4, 'device-b'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(rpc.mock.calls.length, 'B asked once again').toBe(reads + 1)
    expect(holdingAsked('back-to-b')).toEqual(['device-a', 'device-b', 'device-a', 'device-b'])
    expect(getAgentPresenceSnapshot('back-to-b')?.status, 'B does not hold it: not working').not.toBe('working')
    away(); stop()
  })

  // A holding asked in one binding is not the next binding's (@@@presence-stay): an answer that comes back after the local
  // session bound or unbound is dropped, and the new binding is asked once.
  const bound = (sessionId: string) => ({ sessionId, reading: { status: 'working', detail: null }, unseen: false, reviewGate: null,
    providerBlocker: null, statusSourceFault: null, life: null }) as never
  const holdingOut = () => {
    const pending: Array<(holding: string) => void> = []
    ipc.api = { invoke: vi.fn((_c: string, agents: Array<{ agentUserId: string }>) => new Promise(resolve => pending.push(holding => resolve(Object.fromEntries(agents.map(agent => [agent.agentUserId, holding])))))) }
    return pending
  }

  it('a local session binds while its holding is being asked: the late "unheld" does not draw the new session offline', async () => {
    const pending = holdingOut()
    rpc.mockImplementation(echo(1, 'Here', 'this-computer'))
    const away = look(['binding']), stop = await listening()
    await vi.advanceTimersByTimeAsync(10)
    expect(pending).toHaveLength(1)
    setLocalAgentStatus('binding', bound('s-new'))
    pending[0]!('unheld')
    await vi.advanceTimersByTimeAsync(10)
    expect(pending, 'the new binding is asked once').toHaveLength(2)
    pending[1]!('held')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getAgentPresenceSnapshot('binding')?.status).toBe('working')
    expect(pending).toHaveLength(2)
    away(); stop(); setLocalAgentStatus('binding', null)
  })

  it('a local session unbinds while its holding is being asked: the late "held" does not keep it drawn working', async () => {
    const pending = holdingOut()
    rpc.mockImplementation(echo(1, 'Here', 'this-computer'))
    setLocalAgentStatus('unbinding', bound('s-old'))
    const away = look(['unbinding']), stop = await listening()
    await vi.advanceTimersByTimeAsync(10)
    expect(pending).toHaveLength(1)
    setLocalAgentStatus('unbinding', null)
    pending[0]!('held')
    await vi.advanceTimersByTimeAsync(10)
    expect(pending, 'asked once for no binding').toHaveLength(2)
    pending[1]!('unheld')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getAgentPresenceSnapshot('unbinding')?.status).not.toBe('working')
    expect(pending).toHaveLength(2)
    away(); stop()
  })

  it('the read for a new device\'s holding fails: it goes again on the clock, and stops at its first answer', async () => {
    ipc.api = holdingIpc('held')
    rpc.mockImplementation(echo(1))
    const away = look(['moved-failing']), stop = await listening()
    await vi.runAllTimersAsync()
    const reads = rpc.mock.calls.length
    rpc.mockImplementationOnce(async () => ({ data: null, error: { message: 'Failed to fetch' } }))
    rpc.mockImplementation(async () => response({ 'moved-failing': { status: 'not_found' } }))
    pushes(['moved-failing'], id => snapshot(id, 2, 'Moved', 'device-2'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(rpc.mock.calls.length, 'the owed read, then its one retry').toBe(reads + 2)
    away(); stop()
  })

  it('a first read answers not_found, then the first push names this computer: its holding is asked', async () => {
    ipc.api = holdingIpc('unheld')
    let exists = false
    rpc.mockImplementation(async (_name: string, { p_agent_user_ids }: { p_agent_user_ids: string[] }) =>
      response(Object.fromEntries(p_agent_user_ids.map(id => [id, exists ? snapshot(id, 5, 'Here', 'this-computer') : { status: 'not_found' }]))))
    const away = look(['found-later']), stop = await listening()
    await vi.runAllTimersAsync()
    expect(getAgentPresenceSnapshot('found-later')?.error).toBe('Agent presence not found: found-later')
    exists = true
    pushes(['found-later'], id => snapshot(id, 5, 'Here', 'this-computer'))
    await vi.advanceTimersByTimeAsync(10)
    // The push crossed the read's not_found (@@@presence-cross): the read that confirms it draws it, with its holding.
    expect(getAgentPresenceSnapshot('found-later')).toMatchObject({ error: null, payload: { modelName: 'Here' } })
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
    rpc.mockResolvedValue(response({ reappears: { status: 'not_found' } }))
    answer(snapshot('reappears', 9, 'Read before the deletion'))
    await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('reappears')?.error, 'its confirming read says not_found too').toBe('Agent presence not found: reappears')
    rpc.mockImplementation(echo(9, 'Read after it'))
    bus.topic!.onSubscribed!(); await vi.advanceTimersByTimeAsync(10)
    expect(getAgentPresenceSnapshot('reappears')).toMatchObject({ error: null, payload: { modelName: 'Read after it' } })
    away(); stop()
  })

  // @@@presence-cross: a revision orders values, not whether this viewer may still see them (cold review 6324962009).
  describe('a value and a terminal answer that cross: the answer stays drawn, and one read confirms it', () => {
    const offline = (id: string) => ({ status: 'presence', presence: { ...wirePresence(id, 4), device_status: 'offline' } })
    const running = (id: string) => ({ status: 'presence', presence: { ...wirePresence(id, 5, 'Running'), activity_status: 'running' } })
    const denied = { status: 'unauthorized' }
    const notViewable = 'Agent presence is not viewable by current user'

    it('warm offline/4, a newer read denies, then an older running/5 push lands: offline/4 and the denial stay; 3 reads', async () => {
      rpc.mockImplementation(async () => response({ lost: offline('lost') }))
      const away = look(['lost']), stop = await listening()
      await vi.runAllTimersAsync()
      const drawn = getAgentPresenceSnapshot('lost')!
      rpc.mockImplementation(async () => response({ lost: denied })) // the only shared seat is gone
      bus.topic!.onSubscribed!(); await vi.advanceTimersByTimeAsync(10)
      expect(getAgentPresenceSnapshot('lost')?.error).toBe(notViewable)
      pushes(['lost'], running) // published while it could still see it, delivered after
      await vi.advanceTimersByTimeAsync(120_000)
      expect(getAgentPresenceSnapshot('lost')).toMatchObject({ error: notViewable, status: drawn.status, payload: { presenceRevision: 4 } })
      expect(rpc.mock.calls.length).toBe(3)
      pushes(['lost'], running); pushes(['lost'], running); await vi.advanceTimersByTimeAsync(120_000)
      expect(rpc.mock.calls.length, 'its confirming read still denies: the same push again starts no read').toBe(3)
      away(); stop()
    })

    it('cold, its first read out, a running/5 push lands, the read answers a later denial: pending with the denial; 2 reads', async () => {
      const first = Promise.withResolvers<ReturnType<typeof response>>()
      rpc.mockImplementationOnce(() => first.promise).mockImplementation(async () => response({ cold: denied }))
      const stop = await listening(), away = look(['cold'])
      await vi.advanceTimersByTimeAsync(0)
      expect(rpc).toHaveBeenCalledOnce()
      pushes(['cold'], running)
      first.resolve(response({ cold: denied }))
      await vi.advanceTimersByTimeAsync(120_000)
      expect(getAgentPresenceSnapshot('cold')).toMatchObject({ status: 'pending', error: notViewable, payload: null })
      expect(rpc.mock.calls.length).toBe(2)
      pushes(['cold'], running); await vi.advanceTimersByTimeAsync(120_000)
      expect(rpc.mock.calls.length, 'the same push again starts no read').toBe(2)
      away(); stop()
    })

    it('denied, rev 5 held and confirmed, rev 6 held while it is out, the confirmation answers rev 5: not drawn; the next read settles', async () => {
      rpc.mockImplementation(async () => response({ flips: denied }))
      const away = look(['flips']), stop = await listening()
      await vi.runAllTimersAsync()
      const confirming = Promise.withResolvers<ReturnType<typeof response>>()
      rpc.mockImplementationOnce(() => confirming.promise).mockImplementation(async () => response({ flips: denied }))
      pushes(['flips'], running); await vi.advanceTimersByTimeAsync(0)
      expect(rpc.mock.calls.length).toBe(2)
      pushes(['flips'], id => ({ status: 'presence', presence: { ...wirePresence(id, 6, 'Six'), activity_status: 'running' } }))
      confirming.resolve(response({ flips: running('flips') })) // its snapshot is from before rev 6
      await vi.advanceTimersByTimeAsync(120_000)
      expect(getAgentPresenceSnapshot('flips'), 'rev 5 does not cover rev 6, held back since it was asked').toMatchObject({ status: 'pending', error: notViewable, payload: null })
      expect(rpc.mock.calls.length).toBe(3)
      away(); stop()
    })

    it('the confirming read finds it visible: its value is drawn', async () => {
      rpc.mockImplementation(async () => response({ back: denied }))
      const away = look(['back']), stop = await listening()
      await vi.runAllTimersAsync()
      rpc.mockImplementation(async () => response({ back: running('back') })) // a seat taken back
      pushes(['back'], running); await vi.advanceTimersByTimeAsync(10)
      expect(getAgentPresenceSnapshot('back')).toMatchObject({ error: null, payload: { presenceRevision: 5, modelName: 'Running' } })
      expect(rpc.mock.calls.length).toBe(2)
      away(); stop()
    })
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

// @@@presence-order: every cell comes to rest, and at rest draws what a cell read from nothing draws. A coherent server
// (each read answers the facts as they are when it is asked; each push is a commit's own), one script of steps per case,
// on a desktop and on the web. At rest the cell is set beside a fresh one that reads the same final facts, holding and
// binding from nothing: anything else is a cell stuck on a fact that no longer holds.
describe('every cell comes to rest on what is true', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  type Fact = { revision: number; device: string; actions: string[] } | 'not_found' | 'unauthorized'
  const wire = (id: string, fact: Fact) => typeof fact === 'string' ? { status: fact }
    : { status: 'presence', presence: { ...wirePresence(id, fact.revision, 'Agent', fact.device), activity_status: 'running', recent_actions: fact.actions } }
  // device-a: this computer holds the agent; device-b: it does not (drawn offline when it is the device).
  const holdingOf = (device: string) => device === 'device-a' ? 'held' : 'unheld'
  const at = (revision: number, device: string, actions = ['Read']): Fact => ({ revision, device, actions })
  // Steps: a commit and its push (C), a commit whose push comes late (H, delivered by L), a change with no revision and no
  // push (S), the channel standing again (R), the reads out answered (X), the next read failing (F), the local session
  // binding / unbinding while the next holding is asked (B / U), this viewer losing sight of it (D: no push, and a read out
  // takes its snapshot after; @@@presence-cross).
  type Step = ['C' | 'H', Fact] | ['L'] | ['S', string[]] | ['R'] | ['X'] | ['F'] | ['B'] | ['U'] | ['D']
  /** `known`: the older difference under a terminal error (cold review 6323630366): what was drawn before it stays drawn. */
  type Script = { start: Fact; cold?: boolean; failFirst?: boolean; known?: boolean; steps: Step[] }
  const scripts: Record<string, Script> = {
    'moved, its push lands while the first read is out': { start: at(4, 'device-a'), cold: true, steps: [['C', at(5, 'device-b')], ['X']] },
    'first read not_found, then a push on this computer': { start: 'not_found', steps: [['C', at(5, 'device-b')], ['X']] },
    'a failed read retried at the same revision': { start: at(7, 'device-a'), steps: [['F'], ['R'], ['X']] },
    'recent actions change with no revision, the channel stands again': { start: at(2, 'device-a'), steps: [['S', ['Read', 'Edit']], ['R'], ['X']] },
    'A, push B (asked), read A, push B': { start: at(1, 'device-a'), steps: [['C', at(2, 'device-b')], ['X'], ['H', at(3, 'device-a')], ['R'], ['X'], ['C', at(4, 'device-b')], ['X']] },
    'moved, then not_found with its push late': { start: at(1, 'device-a'), steps: [['C', at(2, 'device-b')], ['H', 'not_found'], ['X']] },
    // Known and older than this PR (cold review 6323630366), its smallest sequences: drawn, then not_found / unauthorized
    // by a read after the channel stands again or by a push.
    'drawn, the channel stands again, the read says not_found': { start: at(1, 'device-a'), known: true, steps: [['H', 'not_found'], ['R'], ['X']] },
    'drawn, not_found pushed': { start: at(1, 'device-a'), known: true, steps: [['C', 'not_found'], ['X']] },
    'drawn, the channel stands again, the read says unauthorized': { start: at(1, 'device-a'), known: true, steps: [['H', 'unauthorized'], ['R'], ['X']] },
    'drawn, unauthorized pushed': { start: at(1, 'device-a'), known: true, steps: [['C', 'unauthorized'], ['X']] },
    'moved, its push late, deleted before it lands': { start: at(1, 'device-a'), steps: [['H', at(2, 'device-b')], ['H', 'not_found'], ['L'], ['X'], ['X']] },
    'not_found pushed while a read is out': { start: at(1, 'device-a'), steps: [['R'], ['C', 'not_found'], ['X']] },
    'unauthorized, then visible again at the same revision': { start: at(9, 'device-a'), steps: [['C', 'unauthorized'], ['H', at(9, 'device-a')], ['R'], ['X']] },
    'a late push of an older commit': { start: at(1, 'device-a'), steps: [['H', at(2, 'device-b')], ['C', at(3, 'device-a')], ['L'], ['X']] },
    'moved and back while a read is out': { start: at(1, 'device-a'), steps: [['R'], ['C', at(2, 'device-b')], ['C', at(3, 'device-a')], ['X']] },
    'bound while its holding is asked': { start: at(1, 'device-b'), steps: [['B'], ['R'], ['X']] },
    'unbound while its holding is asked': { start: at(1, 'device-a'), steps: [['B'], ['R'], ['X'], ['U'], ['R'], ['X']] },
    // Cold review 6325165943: a confirmation that answers below what was held back while it was out does not end it.
    'denied, visible at 5, 6 pushed while 5 is confirmed, then denied': { start: 'unauthorized', known: true,
      steps: [['C', at(5, 'device-a')], ['C', at(6, 'device-a')], ['X'], ['D'], ['X']] },
    'denied, visible at 5, 6 pushed while 5 is confirmed': { start: 'unauthorized', steps: [['C', at(5, 'device-a')], ['C', at(6, 'device-a')], ['X'], ['X']] },
  }
  // And every start × middle × end, with and without a binding changing while a holding is asked.
  const starts: Record<string, Omit<Script, 'steps'>> = { cold: { start: at(1, 'device-a'), cold: true }, warm: { start: at(1, 'device-a') },
    'not_found': { start: 'not_found' }, 'failed first': { start: at(1, 'device-a'), failFirst: true } }
  const middles: Record<string, Step[]> = {
    newer: [['C', at(2, 'device-a', ['Edit'])]], moved: [['C', at(2, 'device-b')]], 'moved and back': [['C', at(2, 'device-b')], ['C', at(3, 'device-a')]],
    'late push': [['H', at(2, 'device-b')], ['C', at(3, 'device-a')], ['L']], silent: [['S', ['Read', 'Edit']]],
    'not_found': [['C', 'not_found']], unauthorized: [['C', 'unauthorized']], 'channel stood': [['R']], 'failed, channel stood': [['F'], ['R']],
  }
  const ends: Record<string, Step[]> = { answered: [['X']], 'stood, answered': [['R'], ['X']] }
  for (const [s1, start] of Object.entries(starts)) for (const [m, middle] of Object.entries(middles)) for (const [e, end] of Object.entries(ends)) {
    // A change with no revision and no push is learned only by a read asked after it: a silent change is followed by one.
    const steps = m === 'silent' && e === 'answered' ? [...middle, ['R'] as Step, ...end] : [...middle, ...end]
    for (const bind of [false, true]) scripts[`${s1} × ${m} × ${e}${bind ? ' × bound meanwhile' : ''}`] = { ...start, steps: [...(bind ? [['B'] as Step] : []), ...steps] }
  }
  // A value and a denial that cross (cold review 6324962009), each way, from every start to every end: the denial is drawn
  // over what was drawn before (`known`), never the value that crossed it. Without a binding: a local session draws its own.
  const crossings: Record<string, Step[]> = {
    'denied, then an older push lands': [['H', at(2, 'device-a', ['Edit'])], ['D'], ['R'], ['X'], ['L']],
    'pushed, then denied': [['R'], ['C', at(2, 'device-a', ['Edit'])], ['D']],
  }
  for (const [s1, start] of Object.entries(starts)) for (const [m, middle] of Object.entries(crossings)) for (const [e, end] of Object.entries(ends)) {
    scripts[`${s1} × ${m} × ${e}`] = { ...start, known: true, steps: [...middle, ...end] }
  }
  /** D: this viewer no longer sees it. Nothing is pushed; a read out takes its snapshot after. */
  const loseSight = (id: string, facts: Map<string, Fact>, out: ReadonlyArray<{ snap: Map<string, Fact> | null }>) => {
    facts.set(id, 'unauthorized')
    for (const read of out) read.snap?.set(id, 'unauthorized')
  }
  type Cell = NonNullable<ReturnType<typeof getAgentPresenceSnapshot>>
  const look1 = (cell: Cell | null) => ({ status: cell?.status, label: cell?.presentation.label, revision: cell?.payload?.presenceRevision })
  /** At rest, what a cell read from nothing draws from the same final facts; under a terminal error, the known difference. */
  function sameAsFromNothing(drawn: Cell, truth: Cell, at: { id: string; fresh: string; known?: boolean; before: ReturnType<typeof look1> }): void {
    if (!truth.error) {
      expect({ status: drawn.status, label: drawn.presentation.label, error: drawn.error, revision: drawn.payload?.presenceRevision, actions: drawn.payload?.recentActions },
        'what a cell read from nothing draws').toEqual({ status: truth.status, label: truth.presentation.label, error: truth.error, revision: truth.payload?.presenceRevision, actions: truth.payload?.recentActions })
      return
    }
    expect(drawn.error?.replace(at.id, '<id>'), 'the same error as a cell read from nothing').toBe(truth.error.replace(at.fresh, '<id>'))
    // Known and older than this PR (cold review 6323630366): under a terminal error, a cell that had a value keeps drawing
    // it, one read from nothing is pending (applyError keeps the state drawn). Pinned here, not fixed by reading again.
    expect(truth.status).toBe('pending')
    if (at.known) expect(look1(drawn), 'known difference: what was drawn before the error stays drawn').toEqual(at.before)
    else if (drawn.payload) expect(drawn.status, 'a cell that kept a value draws it, not pending').not.toBe('pending')
    else expect(drawn.status).toBe('pending')
  }
  const cases = (['desktop', 'web'] as const).flatMap(platform => Object.keys(scripts).map(name => [platform, name] as const))
  let n = 0

  it.each(cases)('%s: %s', async (platform, name) => {
    const { start, cold, failFirst, known, steps } = scripts[name]!
    const id = `true-${n}`, fresh = `fresh-${n++}`
    const facts = new Map<string, Fact>([[id, start]])
    const out: Array<{ ids: string[]; snap: Map<string, Fact> | null; resolve: (value: unknown) => void }> = []
    const late: Fact[] = []
    let failNext = failFirst === true, held = cold === true, asked = 0, binding: 'bind' | 'unbind' | null = null
    const bound = (sessionId: string) => ({ sessionId, reading: { status: 'working', detail: null }, unseen: false, reviewGate: null,
      providerBlocker: null, statusSourceFault: null, life: null }) as never
    let local: ReturnType<typeof bound> | null = null
    ipc.api = platform === 'web' ? undefined : { invoke: vi.fn(async (_c: string, agents: Array<{ agentUserId: string; deviceId: string }>) => {
      if (binding && agents.some(agent => agent.agentUserId === id)) { // the binding changes while this holding is out
        local = binding === 'bind' ? bound('s') : null
        setLocalAgentStatus(id, local)
        binding = null
      }
      return Object.fromEntries(agents.map(agent => [agent.agentUserId, holdingOf(agent.deviceId)]))
    }) }
    rpc.mockImplementation((_name: string, { p_agent_user_ids }: { p_agent_user_ids: string[] }) => {
      if (++asked > 40) return new Promise(() => undefined) // a loop is held and counted
      const snap = failNext ? null : new Map(p_agent_user_ids.map(each => [each, facts.get(each)!]))
      failNext = false
      return new Promise(resolve => {
        out.push({ ids: p_agent_user_ids, snap, resolve })
        if (!held) settle()
      })
    })
    const settle = () => {
      for (const read of out.splice(0)) read.resolve(read.snap ? response(Object.fromEntries(read.ids.map(each => [each, wire(each, read.snap!.get(each)!)]))) : { data: null, error: { message: 'Failed to fetch' } })
    }
    const stop = await listening(), away = look([id])
    await vi.advanceTimersByTimeAsync(failFirst ? 1_100 : 0) // a failed first read is retried on the clock
    held = true
    const before = look1(getAgentPresenceSnapshot(id)) // what was drawn before any step: kept under a known terminal error
    for (const step of steps) {
      if (step[0] === 'C' || step[0] === 'H') { facts.set(id, step[1]); if (step[0] === 'C') pushes([id], () => wire(id, step[1])); else late.push(step[1]) }
      else if (step[0] === 'L') { const fact = late.shift()!; pushes([id], () => wire(id, fact)) }
      else if (step[0] === 'S') { const now = facts.get(id)!; if (typeof now !== 'string') facts.set(id, { ...now, actions: step[1] }) }
      else if (step[0] === 'R') bus.topic!.onSubscribed!()
      else if (step[0] === 'X') settle()
      else if (step[0] === 'F') failNext = true
      else if (step[0] === 'D') loseSight(id, facts, out)
      else binding = step[0] === 'B' ? 'bind' : 'unbind'
      await vi.advanceTimersByTimeAsync(0)
    }
    if (known && late.length) { // the error came by a read: drawn so before the late pushes land
      expect(getAgentPresenceSnapshot(id)?.error).toBeTruthy()
      expect(look1(getAgentPresenceSnapshot(id)), 'known difference, before the late push: what was drawn stays').toEqual(before)
    }
    held = false
    for (const fact of late.splice(0)) pushes([id], () => wire(id, fact))
    settle()
    await vi.advanceTimersByTimeAsync(60_000)
    const settled = rpc.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(rpc.mock.calls.length, 'at rest: no read in the second minute').toBe(settled)
    expect(asked, 'reads bounded').toBeLessThanOrEqual(40)
    // The same final facts, holding and binding, read from nothing.
    facts.set(fresh, facts.get(id)!)
    binding = null
    if (local) setLocalAgentStatus(fresh, local)
    const freshAway = look([fresh])
    await vi.advanceTimersByTimeAsync(60_000)
    sameAsFromNothing(getAgentPresenceSnapshot(id)!, getAgentPresenceSnapshot(fresh)!, { id, fresh, known, before })
    freshAway(); away(); stop()
    setLocalAgentStatus(id, null); setLocalAgentStatus(fresh, null)
  })
})

