// @vitest-environment jsdom
// A session's stream reads its pages the way its line names them, and reads what a page left out or did not reach
// itself, once, for every page showing the session: the page before the oldest turn held, a held turn whole.
import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { LeanPage, TimelineAfterResult } from '@gugu/session-core/session-record/contract'
import { followSessionStream, type TimelineStreamClient } from '@/components/session-watch/session-stream'
import { sessionStreamKey, sessionStreams } from '@/components/session-watch/timeline-cache'
import { link } from '@/lib/connection/link'

afterEach(() => { vi.useRealTimers() })

const turn = (id: string, seq: number, form: 'held' | 'whole'): TranscriptTurn => ({
  id, seq, initiator: 'user',
  items: [{ kind: 'execute-tool-call', id: `${id}:call`, seq: 1, toolCallId: 'call', title: 'cat', status: 'done', ...(form === 'held' ? { held: true } : { outputText: 'whole' }) }],
} as unknown as TranscriptTurn)

/** A machine holding turns t1…t4: pages asked folded hold their turns back, pages asked whole do not. */
function machine(pages: TimelineStreamClient['pages']) {
  const ids = ['t1', 't2', 't3', 't4']
  const page = (wanted: string[], lean?: LeanPage) => wanted.map((id) => turn(id, ids.indexOf(id) + 1, lean === 'folded' ? 'held' : 'whole'))
  let push: ((result: TimelineAfterResult) => void) | undefined
  const client = {
    pages, keeps: false,
    fetchSnapshot: vi.fn(async (_device: string, _session: string, limit?: number, lean?: LeanPage) =>
      ({ cursor: { epoch: 'e', seq: 4 }, turns: page(ids.slice(-(limit ?? 2)), lean), settlements: [], hasOlder: true })),
    // Reads back to `until` when it is named, as a host that knows the word does.
    fetchOlder: vi.fn(async (_device: string, _session: string, before: string, limit?: number, lean?: LeanPage, until?: string) => {
      const at = ids.indexOf(before)
      const from = until === undefined ? Math.max(0, at - (limit ?? 1)) : ids.indexOf(until)
      return { epoch: 'e', turns: page(ids.slice(from, at), lean), hasOlder: from > 0 }
    }),
    fetchAfter: vi.fn(async (): Promise<TimelineAfterResult> => { throw new Error('not asked here') }),
    subscribeSession: vi.fn(async () => undefined),
    unsubscribeSession: vi.fn(async () => undefined),
    subscribeSessionEvents: (_device: string, _id: string, receive: (result: TimelineAfterResult) => void) => { push = receive; return () => { push = undefined } },
    subscribeSessionErrors: () => () => undefined,
    onLinkChange: () => () => undefined,
  } satisfies TimelineStreamClient
  return { client, push: (result: TimelineAfterResult) => push?.(result) }
}

async function opened(sessionId: string, pages: TimelineStreamClient['pages']) {
  const { client, push } = machine(pages)
  const failed = vi.fn()
  const reader = followSessionStream({ client, deviceId: 'dev', sessionId, enabled: true }, failed)
  const turns = () => sessionStreams.get()[sessionStreamKey({ deviceId: 'dev', sessionId })]?.timeline.turns ?? []
  await vi.waitFor(() => expect(turns()).toHaveLength(pages.first ?? 2))
  return { client, push, reader, failed, turns }
}
const held = (turns: readonly TranscriptTurn[]) => turns.map((one) => `${one.id}:${(one.items[0] as { held?: true }).held ? 'held' : 'whole'}`)

it('asks for every page in the form and size its line names', async () => {
  const { client, reader } = await opened('s-form', { first: 1, older: 2, lean: 'folded' })
  expect(client.fetchSnapshot).toHaveBeenCalledWith('dev', 's-form', 1, 'folded')
  expect(client.subscribeSession).toHaveBeenCalledWith('dev', 's-form', expect.any(String), { epoch: 'e', seq: 4 }, 'folded')
  await reader.older()
  expect(client.fetchOlder).toHaveBeenCalledWith('dev', 's-form', 't4', 2, 'folded', undefined)
  reader.detach()
})

it('tells the host the turn a far read is going to, and holds whatever the host answers with', async () => {
  const { client, reader, turns } = await opened('s-until', { lean: 'folded' })
  const added = await reader.older('t1')
  expect(client.fetchOlder).toHaveBeenCalledExactlyOnceWith('dev', 's-until', 't3', undefined, 'folded', 't1')
  expect(added.map((one) => one.id)).toEqual(['t1', 't2'])
  expect(turns().map((one) => one.id)).toEqual(['t1', 't2', 't3', 't4'])
  reader.detach()
})

it('reads the page before the oldest turn held into the stream and says which turns it added; two asks at once are one read', async () => {
  const { client, reader, turns } = await opened('s-older', { lean: 'folded' })
  const [first, second] = await Promise.all([reader.older(), reader.older()])
  expect(client.fetchOlder).toHaveBeenCalledTimes(1)
  expect(first.map((one) => one.id)).toEqual(['t2'])
  expect(second).toBe(first)
  expect(turns().map((one) => one.id)).toEqual(['t2', 't3', 't4'])
  reader.detach()
})

it('an older page that arrives after the timeline was reset is not put in front of the new one', async () => {
  const { client, push, reader, turns } = await opened('s-reset', { lean: 'folded' })
  let answer!: () => void
  client.fetchOlder.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve({ epoch: 'e', turns: [turn('t2', 2, 'held')], hasOlder: true }) }))
  const asked = reader.older()
  push({ ok: false, reset: 'source_replaced', snapshot: { cursor: { epoch: 'e2', seq: 1 }, turns: [turn('n1', 1, 'whole')], settlements: [], hasOlder: false } })
  answer()
  expect(await asked).toEqual([])
  expect(turns().map((one) => one.id)).toEqual(['n1'])
  reader.detach()
})

it('reads a held turn whole when a row of it comes on screen, for every page showing the stream', async () => {
  const { client, reader, turns } = await opened('s-held', { lean: 'folded' })
  const other = followSessionStream({ client, deviceId: 'dev', sessionId: 's-held', enabled: true })
  expect(held(turns())).toEqual(['t3:held', 't4:held'])
  reader.fillHeld('t3:call')
  await vi.waitFor(() => expect(held(turns())).toEqual(['t3:whole', 't4:held']))
  // The turn whole: the one before the turn after it, asked with no form.
  expect(client.fetchOlder).toHaveBeenCalledWith('dev', 's-held', 't4', 1)
  other.fillHeld('t4:call')
  await vi.waitFor(() => expect(held(turns())).toEqual(['t3:whole', 't4:whole']))
  expect(client.fetchSnapshot).toHaveBeenLastCalledWith('dev', 's-held', 1)
  reader.detach()
  other.detach()
})

it('a line whose pages are whole holds nothing back: a row on screen reads nothing again', async () => {
  const { client, reader, turns } = await opened('s-whole', {})
  expect(held(turns())).toEqual(['t3:whole', 't4:whole'])
  reader.fillHeld('t3:call')
  await new Promise((resolve) => setTimeout(resolve, 60))
  expect(client.fetchOlder).not.toHaveBeenCalled()
  expect(client.fetchSnapshot).toHaveBeenCalledTimes(1)
  reader.detach()
})

it('tells the page that asked when a held turn cannot be read whole', async () => {
  const { client, reader, failed } = await opened('s-failed', { lean: 'folded' })
  client.fetchOlder.mockRejectedValueOnce(new Error('no answer'))
  reader.fillHeld('t3:call')
  await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1))
  reader.detach()
})

it('after a break longer than its own tries, the network coming back subscribes again and shows what was missed', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { client, push } = machine({ first: 2 })
  let drop: (error: unknown) => void = () => undefined
  let offline = false
  const dropped = () => setTimeout(() => drop(Object.assign(new Error('no network'), { code: 'cloud_transport_uncertain' })))
  const phone = { ...client,
    subscribeSession: vi.fn(async () => { if (offline) dropped(); return undefined }),
    subscribeSessionErrors: (_device: string, _id: string, receive: (error: unknown) => void) => { drop = receive; return () => undefined } }
  const reader = followSessionStream({ client: phone, deviceId: 'dev', sessionId: 's-break', enabled: true })
  const stream = () => sessionStreams.get()[sessionStreamKey({ deviceId: 'dev', sessionId: 's-break' })]
  await vi.advanceTimersByTimeAsync(500)
  expect(stream()?.link).toBe('ok')
  link.os(false)
  offline = true
  dropped()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(stream()).toMatchObject({ phase: 'ready', link: 'lost', error: expect.any(String) })
  const asked = phone.subscribeSession.mock.calls.length
  offline = false
  link.os(true)
  await vi.advanceTimersByTimeAsync(100)
  expect(phone.subscribeSession).toHaveBeenCalledTimes(asked + 1)
  push({ ok: true, batch: { from: 4, cursor: { epoch: 'e', seq: 5 }, turns: [{ ...turn('t5', 5, 'whole'), itemIds: ['t5:call'] }], removedTurnIds: [], settlements: [] } })
  expect(stream()).toMatchObject({ link: 'ok', error: null })
  expect(stream()?.timeline.turns.at(-1)?.id).toBe('t5')
  // Nothing is owed: a later return of the network subscribes nothing.
  link.os(false); link.os(true)
  await vi.advanceTimersByTimeAsync(100)
  expect(phone.subscribeSession).toHaveBeenCalledTimes(asked + 1)
  reader.detach()
})

/** A phone that can refuse its own page, as one report to the cloud that failed makes it: the page hears no network event. */
async function refusedFor(sessionId: string) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { client, push } = machine({ first: 2 })
  let drop: (error: unknown) => void = () => undefined
  const host = { refuses: false }
  const notReady = Object.assign(new Error('not ready'), { code: 'host_not_ready' })
  client.fetchAfter.mockRejectedValue(notReady)
  const refused = () => setTimeout(() => drop(notReady))
  const phone = { ...client,
    subscribeSession: vi.fn(async () => { if (host.refuses) refused(); return undefined }),
    subscribeSessionErrors: (_device: string, _id: string, receive: (error: unknown) => void) => { drop = receive; return () => undefined } }
  const reader = followSessionStream({ client: phone, deviceId: 'dev', sessionId, enabled: true })
  await vi.advanceTimersByTimeAsync(500)
  const said: Array<string | null> = []
  const stream = () => sessionStreams.get()[sessionStreamKey({ deviceId: 'dev', sessionId })]
  const stop = sessionStreams.subscribe(() => { const error = stream()?.error ?? null; if (error !== (said.at(-1) ?? null)) said.push(error) })
  return { phone, push, host, refuse: () => { host.refuses = true; refused() }, stream, said, done: () => { stop(); reader.detach() } }
}
const visible = (state: 'visible' | 'hidden') => { vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state); document.dispatchEvent(new Event('visibilitychange')) }

it('a phone that refuses its page for half a minute is subscribed again by itself, and the failure is said once', async () => {
  const { phone, push, host, refuse, stream, said, done } = await refusedFor('s-refused')
  refuse()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(stream()).toMatchObject({ phase: 'ready', link: 'lost', error: expect.any(String) })
  host.refuses = false
  phone.fetchAfter.mockResolvedValue({ ok: true, batch: { from: 4, cursor: { epoch: 'e', seq: 5 }, turns: [{ ...turn('t5', 5, 'whole'), itemIds: ['t5:call'] }], removedTurnIds: [], settlements: [] } })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(stream()).toMatchObject({ link: 'ok', error: null })
  expect(stream()?.timeline.turns.at(-1)?.id).toBe('t5')
  expect(said).toEqual([expect.any(String), null])
  // Followed again: nothing more is asked, and a push lands.
  const asked = phone.subscribeSession.mock.calls.length
  await vi.advanceTimersByTimeAsync(300_000)
  expect(phone.subscribeSession).toHaveBeenCalledTimes(asked)
  push({ ok: true, batch: { from: 5, cursor: { epoch: 'e', seq: 6 }, turns: [{ ...turn('t6', 6, 'whole'), itemIds: ['t6:call'] }], removedTurnIds: [], settlements: [] } })
  expect(stream()?.timeline.turns.at(-1)?.id).toBe('t6')
  done()
})

it('subscribed again, and the one read after it lost: what was missed still comes, though nothing is pushed any more', async () => {
  const { phone, host, refuse, stream, done } = await refusedFor('s-read-lost')
  refuse()
  host.refuses = false
  phone.fetchAfter.mockRejectedValue(new Error('no answer'))
  await vi.advanceTimersByTimeAsync(7_000)
  expect(stream()).toMatchObject({ link: 'lost', error: expect.any(String) })
  const subscribed = phone.subscribeSession.mock.calls.length
  phone.fetchAfter.mockResolvedValue({ ok: true, batch: { from: 4, cursor: { epoch: 'e', seq: 5 }, turns: [{ ...turn('t5', 5, 'whole'), itemIds: ['t5:call'] }], removedTurnIds: [], settlements: [] } })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(stream()).toMatchObject({ link: 'ok', error: null })
  expect(stream()?.timeline.turns.at(-1)?.id).toBe('t5')
  expect(phone.subscribeSession).toHaveBeenCalledTimes(subscribed)
  done()
})

it('however long a phone refuses, its page asks once in ten seconds', async () => {
  const { phone, refuse, done } = await refusedFor('s-long')
  refuse()
  await vi.advanceTimersByTimeAsync(60_000)
  const asked = phone.subscribeSession.mock.calls.length
  await vi.advanceTimersByTimeAsync(600_000)
  expect(phone.subscribeSession.mock.calls.length - asked).toBeGreaterThan(55)
  expect(phone.subscribeSession.mock.calls.length - asked).toBeLessThan(65)
  done()
})

it('a second failure before the next try puts that try off, ❌ adds one more', async () => {
  const { phone, refuse, done } = await refusedFor('s-one-timer')
  refuse()
  await vi.advanceTimersByTimeAsync(30_000)
  // Said twice more while the next try waits: still one try comes, and the ones after it stay ten seconds apart.
  refuse()
  await vi.advanceTimersByTimeAsync(1_000)
  refuse()
  await vi.advanceTimersByTimeAsync(1_000)
  const asked = phone.subscribeSession.mock.calls.length
  await vi.advanceTimersByTimeAsync(100_000)
  expect(phone.subscribeSession.mock.calls.length - asked).toBeLessThanOrEqual(10)
  done()
})

it('a page not looked at asks for nothing once its quick tries ran out, and asks at once when it is looked at again', async () => {
  const { phone, refuse, done } = await refusedFor('s-hidden')
  visible('hidden')
  refuse()
  await vi.advanceTimersByTimeAsync(20_000)
  const asked = phone.subscribeSession.mock.calls.length
  await vi.advanceTimersByTimeAsync(300_000)
  expect(phone.subscribeSession).toHaveBeenCalledTimes(asked)
  visible('visible')
  await vi.advanceTimersByTimeAsync(0)
  expect(phone.subscribeSession).toHaveBeenCalledTimes(asked + 1)
  vi.restoreAllMocks()
  done()
})

it('a line that never breaks is asked for nothing more than its first page and its subscription', async () => {
  const { phone, done } = await refusedFor('s-steady')
  await vi.advanceTimersByTimeAsync(600_000)
  expect([phone.fetchSnapshot, phone.subscribeSession, phone.fetchAfter].map((ask) => ask.mock.calls.length)).toEqual([1, 1, 0])
  done()
})

it('the network coming back takes a dropped subscription again when no read had failed', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { client } = machine({ first: 2 })
  let drop: (error: unknown) => void = () => undefined
  let offline = false
  const lost = Object.assign(new Error('no network'), { code: 'cloud_transport_uncertain' })
  const phone = { ...client,
    subscribeSession: vi.fn(async () => { if (offline) throw lost; return undefined }),
    subscribeSessionErrors: (_device: string, _id: string, receive: (error: unknown) => void) => { drop = receive; return () => undefined } }
  const reader = followSessionStream({ client: phone, deviceId: 'dev', sessionId: 's-dropped', enabled: true })
  await vi.advanceTimersByTimeAsync(500)
  link.os(false)
  offline = true
  drop(lost)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(client.fetchAfter).not.toHaveBeenCalled()
  const asked = phone.subscribeSession.mock.calls.length
  offline = false
  link.os(true)
  await vi.advanceTimersByTimeAsync(100)
  expect(phone.subscribeSession).toHaveBeenCalledTimes(asked + 1)
  reader.detach()
})

it('the network coming back asks again for a read that failed while the subscription stood', async () => {
  const { client, reader } = await opened('s-read-failed', { first: 2 })
  const stream = () => sessionStreams.get()[sessionStreamKey({ deviceId: 'dev', sessionId: 's-read-failed' })]
  await vi.waitFor(() => expect(stream()?.link).toBe('ok'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  link.os(false)
  void reader.catchUp()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(stream()).toMatchObject({ link: 'lost', error: 'not asked here' })
  const asked = client.fetchAfter.mock.calls.length
  client.fetchAfter.mockResolvedValue({ ok: true, batch: { from: 4, cursor: { epoch: 'e', seq: 4 }, turns: [], removedTurnIds: [], settlements: [] } })
  link.os(true)
  await vi.advanceTimersByTimeAsync(100)
  expect(stream()).toMatchObject({ link: 'ok', error: null })
  expect(client.fetchAfter).toHaveBeenCalledTimes(asked + 1)
  expect(client.subscribeSession).toHaveBeenCalledTimes(1)
  reader.detach()
})

it.each(['resolve', 'reject'] as const)('retains one demand for a reissued held turn while the old read will %s', async mode => {
  const { client, push, reader, failed, turns } = await opened('s-reissue-' + mode, { first: 1, lean: 'folded' })
  vi.useFakeTimers()
  const old = Promise.withResolvers<Awaited<ReturnType<typeof client.fetchSnapshot>>>()
  const page = (epoch: string) => ({ cursor: { epoch, seq: 4 }, turns: [turn('t4', 4, 'whole')], settlements: [], hasOlder: false })
  client.fetchSnapshot.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page('new'))
  try {
    reader.fillHeld('t4:call')
    await vi.advanceTimersByTimeAsync(30)
    expect(client.fetchSnapshot).toHaveBeenCalledTimes(2) // initial and first fill
    push({ ok: false, reset: 'source_replaced', snapshot: { ...page('new'), turns: [turn('t4', 4, 'held')] } })
    reader.fillHeld('t4:call')
    reader.fillHeld('t4:call')
    if (mode === 'resolve') old.resolve(page('e'))
    else old.reject(new Error('superseded read'))
    await vi.advanceTimersByTimeAsync(65)
    expect(failed).not.toHaveBeenCalled()
    expect(client.fetchSnapshot).toHaveBeenCalledTimes(3)
    expect(held(turns())).toEqual(['t4:whole'])
  } finally {
    reader.detach()
  }
})

it('does not merge a whole read of the next epoch into the still displayed turn', async () => {
  const { client, reader, turns } = await opened('s-cross-epoch', { first: 1, lean: 'folded' })
  vi.useFakeTimers()
  const page = { cursor: { epoch: 'next', seq: 1 }, turns: [turn('t4', 4, 'whole')], settlements: [], hasOlder: false }
  client.fetchSnapshot.mockResolvedValueOnce(page)
  try {
    reader.fillHeld('t4:call')
    await vi.advanceTimersByTimeAsync(31)
    const stream = sessionStreams.get()[sessionStreamKey({ deviceId: 'dev', sessionId: 's-cross-epoch' })]!
    expect({ epoch: stream.timeline.cursor?.epoch, rows: held(turns()) }).not.toEqual({ epoch: 'e', rows: ['t4:whole'] })
  } finally {
    reader.detach()
  }
})

it('withdraws a queued whole-page read once the last reader detaches', async () => {
  const { client, reader } = await opened('s-cancel-held', { first: 1, lean: 'folded' })
  vi.useFakeTimers()
  reader.fillHeld('t4:call')
  reader.detach()
  await vi.advanceTimersByTimeAsync(31)
  expect(client.fetchSnapshot).toHaveBeenCalledTimes(1)
})
