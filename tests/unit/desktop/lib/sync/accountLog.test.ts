// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAccountListeners, createAccountLog, headOf, PAGE } from '../../../../../apps/desktop/src/lib/account/accountLog'
import { createClock } from '../../../../../apps/desktop/src/lib/connection/clock'

/** The log of a server that has said `head` numbers, and one account reading it. */
function account() {
  const server = { head: 0, held: 0, fails: 0 }
  const say = {} as { number: (payload: unknown) => void; stood: (again: boolean) => void; settled: (topics: readonly string[]) => void; look: () => void }
  const clock = createClock(() => true), listeners = createAccountListeners(clock)
  const since = vi.fn(async (cursor: string): Promise<unknown> => {
    if (server.fails > 0) { server.fails -= 1; throw new Error('503') }
    const from = Number(cursor)
    if (from < server.held) throw new Error(`revision gap after ${from}, first available ${server.held + 1}`)
    const operations = Array.from({ length: Math.min(PAGE, server.head - from) }, (_, i) => ({ revision: String(from + i + 1), event: 'friendship_changed', payload: { n: from + i + 1 } }))
    return { operations, has_more: from + operations.length < server.head }
  })
  const readWhole = vi.fn(async (): Promise<void> => { log.whole(String(server.head)) })
  const log = createAccountLog({
    accountId: 'me', clock, listeners, since, readWhole,
    listen: (_id, _event, onEvent, onStood) => { say.number = onEvent; say.stood = onStood!; return () => undefined },
    onSettled: (listener) => { say.settled = listener; return () => undefined },
    link: { onLook: (listener) => { say.look = listener; return () => undefined } },
  })
  const heard: number[] = [], again = vi.fn()
  listeners.subscribe('friendship_changed', (operations) => { for (const { payload } of operations) heard.push((payload as { n: number }).n) }, again)
  return { server, log, since, readWhole, heard, again, listeners, say, pages: () => since.mock.calls.map(([cursor]) => cursor) }
}
const announce = (at: ReturnType<typeof account>, by = 1) => { at.server.head += by; at.say.number({ revision: at.server.head }) }
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('from where it goes on', () => {
  it('nothing is read before my list said the number; from then, one page for what is announced', async () => {
    const at = account()
    announce(at); await pass()
    expect(at.pages()).toEqual([])
    at.log.whole('1'); await pass()
    expect(at.pages()).toEqual([])
    expect(at.again).toHaveBeenCalledTimes(1)
    announce(at); await pass()
    expect(at.pages()).toEqual(['1'])
    expect(at.heard).toEqual([2])
  })

  it('announced again, or an older number: nothing', async () => {
    const at = account()
    at.server.head = 5; at.log.whole('5')
    at.say.number({ revision: 5 }); at.say.number({ revision: 3 }); await pass()
    expect(at.pages()).toEqual([])
  })

  it('numbers announced while a page is out: one more page for all of them', async () => {
    const at = account()
    at.log.whole('0')
    const out = Promise.withResolvers<void>(), read = at.since.getMockImplementation()!
    at.since.mockImplementationOnce(async (cursor) => { const answer = await read(cursor); await out.promise; return answer })
    announce(at); announce(at); announce(at); announce(at)
    out.resolve(); await pass()
    expect(at.pages()).toEqual(['0', '1'])
    expect(at.heard).toEqual([1, 2, 3, 4])
  })

  it('a break: the number to go on from is my list\'s, and no page is read whatever was said meanwhile', async () => {
    const at = account()
    at.log.whole('0')
    at.say.look(); at.server.head = 10_000
    at.log.whole('10000'); await pass(60_000)
    expect(at.pages()).toEqual([])
    expect(at.again).toHaveBeenCalledTimes(2)
  })

  it('its topic stood again alone: one page. With my own channel: none', async () => {
    const at = account()
    at.log.whole('0'); at.server.head = 1
    at.say.stood(true); at.say.settled(['gugu:user:me:events', 'user:me']); await pass()
    expect(at.pages()).toEqual([])
    at.say.stood(true); at.say.settled(['gugu:user:me:events']); await pass()
    expect(at.pages()).toEqual(['0'])
    expect(at.heard).toEqual([1])
  })
})

describe('too far behind', () => {
  it('a page that does not reach the end: my whole list once, and on from the number it says', async () => {
    const at = account()
    at.log.whole('0')
    announce(at, PAGE + 1); await pass()
    expect(at.pages()).toEqual(['0'])
    expect(at.readWhole).toHaveBeenCalledTimes(1)
    expect(at.heard).toEqual([])
    expect(at.again).toHaveBeenCalledTimes(2)
    announce(at); await pass()
    expect(at.pages()).toEqual(['0', String(PAGE + 1)])
  })

  it('the server holds it no more: the same', async () => {
    const at = account()
    at.log.whole('0')
    at.server.held = 900
    announce(at, 1_000); await pass()
    expect(at.readWhole).toHaveBeenCalledTimes(1)
    expect(at.again).toHaveBeenCalledTimes(2)
  })

  it('still too far behind after my list: on the clock, longer each time, and at once after a break', async () => {
    const at = account()
    at.log.whole('0')
    at.server.held = 900
    at.readWhole.mockImplementation(async () => { at.log.whole('10') })
    announce(at, 1_000); await pass()
    expect(at.readWhole).toHaveBeenCalledTimes(1)
    announce(at); await pass(999)
    expect(at.readWhole).toHaveBeenCalledTimes(1)
    await pass(1)
    expect(at.readWhole).toHaveBeenCalledTimes(2)
    await pass(1_999)
    expect(at.readWhole).toHaveBeenCalledTimes(2)
    await pass(1)
    expect(at.readWhole).toHaveBeenCalledTimes(3)
    at.say.look(); at.log.whole(String(at.server.head)); announce(at); await pass()
    expect(at.heard).toEqual([1_002])
  })
})

describe('what fails', () => {
  it('a page: on the clock, from the same number; nothing is lost', async () => {
    const at = account()
    at.log.whole('0')
    at.server.fails = 2
    announce(at); await pass(999)
    expect(at.pages()).toEqual(['0'])
    await pass(1); await pass(2_000)
    expect(at.pages()).toEqual(['0', '0', '0'])
    expect(at.heard).toEqual([1])
  })

  it('news does not bring the next try forward, and is read with it', async () => {
    const at = account()
    at.log.whole('0')
    at.server.fails = 1
    announce(at); await pass(500)
    announce(at); await pass(499)
    expect(at.pages()).toEqual(['0'])
    await pass(1)
    expect(at.pages()).toEqual(['0', '0'])
    expect(at.heard).toEqual([1, 2])
  })

  it('stopped while a page is out: told to nobody, and nothing is tried again', async () => {
    const at = account()
    at.log.whole('0')
    const out = Promise.withResolvers<unknown>()
    at.since.mockImplementationOnce(() => out.promise)
    announce(at); at.log.stop()
    out.resolve({ operations: [{ revision: '1', event: 'friendship_changed', payload: { n: 1 } }], has_more: false })
    await pass(60_000)
    expect(at.heard).toEqual([])
    expect(at.pages()).toEqual(['0'])
  })

  it('an event nobody here reads holds up none after it', async () => {
    const at = account()
    at.log.whole('0')
    at.since.mockImplementationOnce(async () => ({
      operations: [{ revision: '1', event: 'not known to this build', payload: {} }, { revision: '2', event: 'friendship_changed', payload: { n: 2 } }], has_more: false,
    }))
    announce(at, 2); await pass()
    expect(at.heard).toEqual([2])
  })

  it('a page whose numbers skip: told to nobody', async () => {
    const at = account()
    at.log.whole('0')
    at.since.mockImplementation(async () => ({ operations: [{ revision: '2', event: 'friendship_changed', payload: { n: 2 } }], has_more: false }))
    announce(at, 2); await pass()
    expect(at.heard).toEqual([])
  })

  it('one reader: it alone reads what it keeps again when its turn comes; the others heard the page', async () => {
    const at = account(), resync = vi.fn()
    at.listeners.subscribe('friendship_changed', () => { throw new Error('no') }, resync)
    at.log.whole('0'); await pass(); resync.mockClear(); at.again.mockClear()
    announce(at); await pass()
    expect(at.heard).toEqual([1])
    await pass(1_000)
    expect(resync).toHaveBeenCalledTimes(1)
    expect(at.again).not.toHaveBeenCalled()
  })
})

it('the number of an announcement is read as it comes; any other shape says only that there is news', () => {
  expect([headOf({ revision: 7 }), headOf({ revision: '7' }), headOf({ revision: '07' }), headOf({ revision: 1.5 }), headOf({}), headOf(null)]).toEqual(['7', '7', null, null, null, null])
})
