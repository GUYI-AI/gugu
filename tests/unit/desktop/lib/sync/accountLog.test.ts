// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { headOf, PAGE } from '@gugu/core/shared/accountLog'
import { createAccountListeners, createAccountLog, PAGES } from '../../../../../apps/desktop/src/lib/account/accountLog'
import { createClock } from '../../../../../apps/desktop/src/lib/connection/clock'

/** The log of a server that has said `head` numbers, and one account reading it. */
function account(mayRun: () => boolean = () => true) {
  const server = { head: 0, held: 0, fails: 0 }
  const say = {} as { number: (payload: unknown) => void; stood: (again: boolean) => void; settled: (topics: readonly string[]) => void; look: () => void }
  const clock = createClock(mayRun), listeners = createAccountListeners(clock)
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
  return { server, log, since, readWhole, heard, again, listeners, say, clock, pages: () => since.mock.calls.map(([cursor]) => cursor) }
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

  it('a break with nothing said: one empty page from where it was, at once, and nobody reads again', async () => {
    const at = account()
    at.log.whole('0')
    at.say.look(); at.log.whole('0'); await pass(60_000)
    expect(at.pages()).toEqual(['0'])
    expect(at.again).toHaveBeenCalledTimes(1)
  })

  it('a break with something said: one page from where it was, heard in order; nobody reads again', async () => {
    const at = account()
    at.log.whole('0')
    at.server.head = 3; at.say.look()
    at.log.whole('3'); await pass(60_000)
    expect(at.pages()).toEqual(['0'])
    expect(at.heard).toEqual([1, 2, 3])
    expect(at.again).toHaveBeenCalledTimes(1)
    expect(at.readWhole).not.toHaveBeenCalled()
  })

  it('a break: the page goes at the return, not after my list\'s answer; one my list never answers holds up nothing', async () => {
    const at = account()
    at.log.whole('0')
    at.server.head = 3
    at.say.look(); await pass()
    expect(at.pages()).toEqual(['0'])
    expect(at.heard).toEqual([1, 2, 3])
    expect(at.readWhole).not.toHaveBeenCalled()
  })

  it('known cost: a page failed as the link went, the clock\'s retry at the return is followed by one more page, empty, nothing told twice', async () => {
    // The link's return wakes the clock first (what failed goes now), then says look: both would read from the same number.
    let up = true
    const at = account(() => up)
    at.log.whole('0')
    up = false
    at.server.fails = 1; announce(at); await pass(60_000)
    expect(at.pages()).toEqual(['0'])
    up = true
    at.clock.wake(); at.say.look(); await pass()
    expect(at.pages()).toEqual(['0', '0', '1'])
    expect(at.heard).toEqual([1])
  })

  /**
   * A page out before the break, answered only after the return, as of the moment it was sent. The log reads again at any
   * return, whether the link counted a break or the return only looks: the cases below are the same to it, and stay as
   * cases for any rule that would tell them apart.
   */
  function heldOverBreak(at: ReturnType<typeof account>) {
    at.log.whole('0')
    const out = Promise.withResolvers<void>(), read = at.since.getMockImplementation()!
    at.since.mockImplementationOnce(async (cursor) => { const answer = await read(cursor); await out.promise; return answer })
    announce(at)
    at.server.head = 2 // said during the break
    return out
  }

  it('a page sent before the break and answered after the return, my list never answering: what was said meanwhile is read at once', async () => {
    const at = account()
    const out = heldOverBreak(at)
    await pass(); at.say.look()
    out.resolve(); await pass()
    expect(at.pages()).toEqual(['0', '1'])
    expect(at.heard).toEqual([1, 2])
  })

  it('the same, my list answering first with an older number: what was said meanwhile is still read', async () => {
    const at = account()
    const out = heldOverBreak(at)
    await pass(); at.say.look()
    at.log.whole('1'); out.resolve(); await pass()
    expect(at.pages()).toEqual(['0', '1'])
    expect(at.heard).toEqual([1, 2])
  })

  // A return that only looks (link.appReturned: the person came back, the socket closed, the document online) moves no
  // break: the socket's end was not taken for one (it had not stood), or a later answer proved the link meanwhile.
  it.each(['the socket ended before its channels stood', 'the socket ended after they stood, a later answer proving the link'])(
    'a page sent before a return that only looks (%s), answered after it, my list never answering: what was said meanwhile is read at once', async () => {
      const at = account()
      const out = heldOverBreak(at)
      await pass(); at.say.look()
      out.resolve(); await pass()
      expect(at.pages()).toEqual(['0', '1'])
      expect(at.heard).toEqual([1, 2])
    })

  it('the same, my list answering late with the number: one page more, nothing told twice', async () => {
    const at = account()
    const out = heldOverBreak(at)
    await pass(); at.say.look()
    out.resolve(); await pass()
    at.log.whole('2'); await pass()
    expect(at.pages()).toEqual(['0', '1'])
    expect(at.heard).toEqual([1, 2])
  })

  it('a break, and my list answers twice: the second answer reads nothing the first had read', async () => {
    const at = account()
    at.log.whole('0')
    at.server.head = 3; at.say.look()
    at.log.whole('3'); await pass()
    at.log.whole('3'); await pass()
    expect(at.pages()).toEqual(['0'])
    at.server.head = 4; at.log.whole('4'); await pass()
    expect(at.pages()).toEqual(['0', '3'])
    expect(at.heard).toEqual([1, 2, 3, 4])
  })

  it('a break with more than PAGES pages said: PAGES of them, then my list once more, and on from where it stands', async () => {
    const at = account()
    at.log.whole('0')
    at.server.head = PAGE * PAGES + 10; at.say.look()
    at.log.whole(String(at.server.head)); await pass(60_000)
    expect(at.pages()).toEqual(Array.from({ length: PAGES }, (_, i) => String(i * PAGE)))
    expect(at.heard).toEqual(Array.from({ length: (PAGES - 1) * PAGE }, (_, i) => i + 1))
    expect(at.readWhole).toHaveBeenCalledTimes(1)
    expect(at.again).toHaveBeenCalledTimes(2)
    announce(at); await pass()
    expect(at.pages().at(-1)).toBe(String(PAGE * PAGES + 10))
    expect(at.heard.at(-1)).toBe(PAGE * PAGES + 11)
  })

  it('a break, too far before the return\'s list has answered: my list once more; the return\'s answers then read nothing again', async () => {
    const at = account()
    at.log.whole('0')
    at.server.head = PAGE * PAGES + 10; at.say.look()
    at.say.stood(true); at.say.settled(['gugu:user:me:events']); await pass(60_000)
    expect(at.pages()).toHaveLength(PAGES)
    expect(at.readWhole).toHaveBeenCalledTimes(1)
    expect(at.again).toHaveBeenCalledTimes(2)
    at.log.whole(String(at.server.head)); await pass()
    at.log.whole(String(at.server.head)); await pass()
    expect(at.again).toHaveBeenCalledTimes(2)
    expect(at.pages()).toHaveLength(PAGES)
  })

  it('a break after which the server no longer holds where it was: my list once more, and on from where it stands', async () => {
    const at = account()
    at.log.whole('0')
    at.server.held = 900; at.server.head = 1_000; at.say.look()
    at.log.whole('1000'); await pass(60_000)
    expect(at.pages()).toEqual(['0'])
    expect(at.readWhole).toHaveBeenCalledTimes(1)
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
  it('a page that does not reach the end: the next one at once, and all of it is heard', async () => {
    const at = account()
    at.log.whole('0')
    announce(at, PAGE + 1); await pass()
    expect(at.pages()).toEqual(['0', String(PAGE)])
    expect(at.readWhole).not.toHaveBeenCalled()
    expect(at.heard).toEqual(Array.from({ length: PAGE + 1 }, (_, i) => i + 1))
    expect(at.again).toHaveBeenCalledTimes(1)
  })

  it('a page that fails among them is tried again on the clock and counts on: PAGES in a row in all, then the jump', async () => {
    const at = account()
    at.log.whole('0')
    const read = at.since.getMockImplementation()!
    let fails = 1
    at.since.mockImplementation(async (cursor) => { if (cursor === String(5 * PAGE) && fails-- > 0) throw new Error('503'); return read(cursor) })
    announce(at, PAGE * PAGES + 1); await pass(); await pass(1_000)
    expect(at.pages()).toEqual([...Array.from({ length: 6 }, (_, i) => String(i * PAGE)), ...Array.from({ length: PAGES - 5 }, (_, i) => String((i + 5) * PAGE))])
    expect(at.readWhole).toHaveBeenCalledTimes(1)
  })

  it('a return in the middle of a catch-up counts its pages afresh: 5 before it and PAGES after it reach the end, with no jump', async () => {
    const at = account()
    at.log.whole('0')
    const read = at.since.getMockImplementation()!, out = Promise.withResolvers<void>()
    at.since.mockImplementation(async (cursor) => { if (cursor === String(5 * PAGE)) await out.promise; return read(cursor) })
    announce(at, PAGE * (PAGES + 4) + 1); await pass()
    expect(at.pages()).toHaveLength(6)
    at.say.look(); out.resolve(); at.log.whole(String(at.server.head)); await pass()
    expect(at.pages()).toHaveLength(5 + PAGES)
    expect(at.readWhole).not.toHaveBeenCalled()
    expect(at.again).toHaveBeenCalledTimes(1)
    expect(at.heard).toHaveLength(at.server.head)
  })

  it('PAGES pages, none of them reaching the end: my whole list once, and on from the number it says', async () => {
    const at = account()
    at.log.whole('0')
    announce(at, PAGE * PAGES + 1); await pass()
    expect(at.pages()).toHaveLength(PAGES)
    expect(at.readWhole).toHaveBeenCalledTimes(1)
    expect(at.again).toHaveBeenCalledTimes(2)
    announce(at); await pass()
    expect(at.pages().at(-1)).toBe(String(PAGE * PAGES + 1))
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
    // After the break my list answers where the server stands: the log goes on from where it was, the server no longer
    // holds that, and my list (read once more, at once) is where it goes on from.
    at.readWhole.mockImplementation(async () => { at.log.whole(String(at.server.head)) })
    at.say.look(); at.log.whole(String(at.server.head)); await pass()
    announce(at); await pass()
    expect(at.heard).toEqual([1_002])
  })
})

/**
 * My list read as production reads it (listRead `refresh`): asked while a read is out, the same read; its answer comes
 * before that read is over. Each read answers the number it is given here.
 */
function heldList(at: ReturnType<typeof account>) {
  const out: Array<(revision: string) => void> = []
  let current: Promise<void> | null = null
  at.readWhole.mockImplementation(() => current ??= new Promise<void>((resolve) => out.push((revision) => {
    at.log.whole(revision) // inside the read: a read asked for now would join this one
    current = null
    resolve()
  })))
  return { out, answer: (revision: string, which = out.length - 1) => out.splice(which, 1)[0]!(revision) }
}

describe('@@@floor: an answer of my list from before what was read', () => {
  it('a return\'s list answers late and old, after a jump joined it: not taken, and my list is read once more on the clock', async () => {
    const at = account(), list = heldList(at)
    at.log.whole('0')
    at.server.head = PAGE * PAGES + 11
    at.say.look(); void at.readWhole() // the return's read, out and held, as of 0; the pages go from the return itself
    await pass()
    expect(at.pages()).toHaveLength(PAGES)
    expect(at.readWhole).toHaveBeenCalledTimes(2) // the jump joined the return's read: no new one
    expect(list.out).toHaveLength(1)
    list.answer('0'); await pass()
    expect(at.again).toHaveBeenCalledTimes(1)
    await pass(1_000)
    expect(list.out).toHaveLength(1) // a fresh read, sent once the old one was over
    list.answer(String(at.server.head)); await pass()
    expect(at.again).toHaveBeenCalledTimes(2)
    announce(at); await pass()
    expect(at.pages().at(-1)).toBe(String(PAGE * PAGES + 11))
    expect(at.heard.at(-1)).toBe(PAGE * PAGES + 12)
  })

  it('old answers again and again: asked once per turn of the clock, never in a loop', async () => {
    const at = account(), list = heldList(at)
    at.log.whole('0')
    announce(at, PAGE * PAGES + 1); await pass()
    expect(list.out).toHaveLength(1)
    list.answer('0'); await pass(1_000)
    expect(at.readWhole).toHaveBeenCalledTimes(2)
    list.answer('0'); await pass(1_999)
    expect(at.readWhole).toHaveBeenCalledTimes(2)
    await pass(1)
    expect(at.readWhole).toHaveBeenCalledTimes(3)
    expect(at.again).toHaveBeenCalledTimes(1)
  })

  it('no break: a late answer from before the jump is not taken; the jump\'s own answer is', async () => {
    const at = account(), list = heldList(at)
    at.log.whole('0')
    announce(at, PAGE * PAGES + 1); await pass()
    expect(list.out).toHaveLength(1)
    at.log.whole('100'); await pass() // an earlier read's answer, arriving now
    expect(at.again).toHaveBeenCalledTimes(1)
    expect(at.pages()).toHaveLength(PAGES)
    list.answer(String(at.server.head)); await pass()
    expect(at.again).toHaveBeenCalledTimes(2)
    announce(at); await pass()
    expect(at.pages().at(-1)).toBe(String(PAGE * PAGES + 1))
  })

  it('an answer exactly at the floor is taken: on from there, nothing told twice', async () => {
    const at = account(), list = heldList(at)
    at.log.whole('0')
    announce(at, PAGE * PAGES + 1); await pass()
    list.answer(String(PAGE * PAGES)); await pass()
    expect(at.again).toHaveBeenCalledTimes(2)
    expect(at.pages().at(-1)).toBe(String(PAGE * PAGES))
    expect(at.heard.at(-1)).toBe(PAGE * PAGES + 1)
    expect(new Set(at.heard).size).toBe(at.heard.length)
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
