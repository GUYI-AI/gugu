// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClock } from '../../../../../apps/desktop/src/lib/connection/clock'
import { createLink } from '../../../../../apps/desktop/src/lib/connection/link'
import type { ChannelState } from '../../../../../apps/desktop/src/lib/connection/channels'
import { createCellTable } from '../../../../../apps/desktop/src/lib/sync/cells'
import { createListRead, type Announced } from '../../../../../apps/desktop/src/lib/sync/listRead'
import { readMyList } from '../../../../../apps/desktop/src/lib/sync/listAnswers'
import { createServer, ME, type Sent } from './server'

/** The list's reads, over a server model and channels that stand, fall and refuse when the test says so. */
function client() {
  const server = createServer()
  const link = createLink({ online: true, expired: () => false, onCredential: () => undefined })
  const clock = createClock(() => link.state() === 'up')
  link.onBack(clock.wake)
  type Listener = { onEvent: (payload: unknown, event: string) => void; onState?: (state: ChannelState) => void }
  const listeners = new Map<string, Listener>(), standing = new Set<string>(), settledListeners = new Set<(topics: readonly string[]) => void>()
  let settled = false
  const asked: Array<readonly string[] | null> = [], asks: string[] = [], announced: Announced[] = [], decided: Array<[string, boolean]> = []
  const behind: string[] = [], states: unknown[] = []
  /** What my_list does instead of answering. */
  const fail = { whole: 0, ids: new Set<string>(), asks: 0 }
  const held: Array<() => void> = []
  let hold = false
  /** Reads that will never be answered, until they are given up. */
  const hung: Array<() => void> = []
  const table = createCellTable(ME, group => behind.push(group))
  const list = createListRead({
    viewerId: ME, table, link, clock,
    connection: {
      listen(topic, _event, onEvent, onState) { listeners.set(topic, { onEvent, onState }); return () => { listeners.delete(topic); standing.delete(topic) } },
      settled: () => settled,
      onSettled(listener) { settledListeners.add(listener); return () => { settledListeners.delete(listener) } },
    },
    server: {
      async myList(ids) {
        asked.push(ids)
        if (ids ? ids.some(id => fail.ids.has(id)) : fail.whole-- > 0) throw new Error('no answer')
        if (self.hang) await new Promise<void>((_resolve, reject) => hung.push(() => reject(new Error('timed out'))))
        const answer = structuredClone(server.myList(ids)) // as it was sent: the model goes on
        if (hold) await new Promise<void>(resolve => held.push(resolve))
        return answer
      },
      async isMember(id) { asks.push(`seat ${id}`); if (fail.asks-- > 0) throw new Error('no answer'); return server.isMember(id) },
      async topicsOf(group) { asks.push(`topics ${group}`); return server.topics(group) },
    },
    people: async () => undefined, heard: async () => undefined, unnamed: () => undefined, whole: state => states.push(state), announce: messages => announced.push(...messages),
    told: () => undefined, behind: group => behind.push(group), decided: (id, readable) => decided.push([id, readable]),
  })
  const wait = (ms = 1) => vi.advanceTimersByTimeAsync(ms)
  const say = (topics: Iterable<string>, state: ChannelState) => {
    for (const topic of topics) { if (state === 'stood') standing.add(topic); else standing.delete(topic); listeners.get(topic)?.onState?.(state) }
  }
  const self = {
    hang: false, giveUp() { for (const end of hung.splice(0)) end() },
    server, link, clock, table, list, asked, asks, announced, decided, behind, states, fail, held, listeners, wait,
    holding(on: boolean) { hold = on },
    /** Every channel wanted is answered, and the wave is over. */
    async stand(refused: readonly string[] = []) {
      const topics = [...listeners.keys()].filter(topic => !standing.has(topic))
      say(topics.filter(topic => !refused.includes(topic)), 'stood')
      say(refused, 'refused')
      settled = true
      for (const listener of settledListeners) listener(topics)
      await wait()
    },
    fall(topics: Iterable<string> = [...standing]) { settled = false; say([...topics], 'fell') },
    push(sent: readonly Sent[]) { for (const { channel, event, payload } of sent) if (standing.has(channel)) listeners.get(channel)?.onEvent(payload, event) },
    names: () => table.listed().map(c => c.id).sort(),
  }
  return self
}
type Client = ReturnType<typeof client>
let at: Client
const HEAD = (group: string) => `chat:${group}:head`

beforeEach(async () => {
  vi.useFakeTimers()
  at = client()
  at.server.add('dm1', 'dm'); at.server.add('dm2', 'dm'); at.server.add('g1', 'group'); at.server.add('g2', 'group')
  at.server.add('g1/a', 'topic', 'g1'); at.server.add('g1/b', 'topic', 'g1'); at.server.add('g2/a', 'topic', 'g2')
})
afterEach(() => { at.list.stop(); vi.useRealTimers() })
/** Started, read and standing; what that took is forgotten. */
async function standing() {
  at.list.start()
  await at.wait()
  await at.stand()
  at.asked.length = 0
  at.states.length = 0
}

describe('how often my list is read', () => {
  it('twice at a start: at once, and when the joins are answered', async () => {
    at.list.start()
    await at.wait()
    expect(at.asked).toEqual([null])
    expect(at.names()).toHaveLength(7)
    expect([...at.listeners.keys()].sort()).toEqual([HEAD('g1'), HEAD('g2'), `user:${ME}`])
    await at.stand()
    expect(at.asked).toEqual([null, null])
    await at.wait(60_000)
    expect(at.asked).toHaveLength(2)
  })

  it('nothing while it stands: messages, names and settings come with their values', async () => {
    await standing()
    at.push(at.server.message('g1', 'bo', true))
    at.push(at.server.message('g1/a', 'bo', false))
    at.push(at.server.message('dm1', 'bo', false))
    at.push(at.server.rename('g1', 'new name'))
    at.push(at.server.settings('g2', { pinned: true }))
    await at.wait(60_000)
    expect(at.asked).toEqual([])
    expect(at.table.get('g1')!.chat!.value.name).toBe('new name')
  })

  it('twice after a break, however long it was', async () => {
    await standing()
    at.fall()
    at.link.os(false)
    at.server.message('g1', 'bo', true)
    await at.wait(8 * 3_600_000)
    expect(at.asked).toEqual([])
    at.link.os(true)
    await at.wait()
    expect(at.asked).toEqual([null])
    await at.stand()
    expect(at.asked).toEqual([null, null])
    expect(at.announced).toEqual([])
  })

  it('one is out and the link breaks and comes back three times: none is sent for that, and one when the joins are answered', async () => {
    await standing()
    at.fall(); at.link.os(false)
    at.holding(true)
    for (let n = 0; n < 3; n += 1) { at.link.os(true); await at.wait(); at.link.os(false); await at.wait() }
    at.link.os(true)
    await at.wait()
    expect(at.asked).toEqual([null])
    await at.stand() // the first may hang on a connection that is dead: it holds nothing up
    expect(at.asked).toEqual([null, null])
    at.holding(false)
    for (const answer of at.held.splice(0)) answer()
    await at.wait(60_000)
    expect(at.asked).toEqual([null, null])
  })

  it('one that hung and fails after the next was answered: nothing is read for it, and nothing says the list failed', async () => {
    await standing()
    at.fall(); at.link.os(false)
    at.hang = true
    at.link.os(true)
    await at.wait()
    at.hang = false
    await at.stand()
    expect(at.asked).toEqual([null, null])
    at.giveUp()
    await at.wait(60_000)
    expect(at.asked).toEqual([null, null])
    expect(at.states).not.toContain('failed')
  })

  it('one hangs and the read after the joins fails: that failure is said, and it is tried again on the clock', async () => {
    await standing()
    at.fall(); at.link.os(false)
    at.hang = true
    at.link.os(true)
    await at.wait()
    at.hang = false
    at.fail.whole = 1
    await at.stand()
    expect(at.asked).toEqual([null, null])
    expect(at.states).toContain('failed')
    await at.wait(1_000)
    expect(at.asked).toEqual([null, null, null])
    expect(at.states.at(-1)).toMatchObject({ revision: expect.any(String) as string })
    at.giveUp()
    await at.wait(60_000)
    expect(at.asked).toHaveLength(3)
  })

  it('one is answered after the read that followed it, as of before: the list does not go back', async () => {
    await standing()
    at.fall(); at.link.os(false)
    at.holding(true)
    at.link.os(true)
    await at.wait() // its answer is made now
    at.holding(false)
    at.server.message('g1', 'bo', true)
    at.server.rename('g1', 'new name')
    await at.stand()
    const row = () => [at.table.get('g1')!.chat!.value.name, at.names()]
    const after = row()
    expect(after[0]).toBe('new name')
    for (const answer of at.held.splice(0)) answer()
    await at.wait(60_000)
    expect(row()).toEqual(after)
    expect(at.asked).toEqual([null, null])
  })

  it('a read sent since the break is this one: other answers, the OS saying online and the person coming back start no second', async () => {
    await standing()
    at.fall(); at.link.os(false)
    at.holding(true)
    at.link.request()('served') // the desktop's main process was answered first
    at.link.os(true)
    at.link.appReturned()
    await at.wait()
    expect(at.asked).toEqual([null])
    at.holding(false)
    for (const answer of at.held.splice(0)) answer()
    await at.stand()
    expect(at.asked).toEqual([null, null])
  })

  it('a read that failed and goes again when the person comes back is not sent once more by the clock', async () => {
    at.fail.whole = 1
    at.list.start()
    await at.wait()
    at.holding(true)
    at.link.appReturned()
    await at.wait(5_000)
    expect(at.asked).toEqual([null, null])
  })

  it('one group stands again: that group and its topics, in one request', async () => {
    await standing()
    at.fall([HEAD('g1')])
    at.server.message('g1/a', 'bo', true)
    await at.stand()
    expect(at.asked.map(ids => [...ids!].sort())).toEqual([['g1', 'g1/a', 'g1/b']])
    expect(at.behind).toContain('g1')
    expect(at.announced).toEqual([])
  })

  it('my own channel stands again: the whole list, once', async () => {
    await standing()
    at.fall([`user:${ME}`])
    await at.stand()
    expect(at.asked).toEqual([null])
  })

  it('a number skipped: that group and its topics, once', async () => {
    await standing()
    at.server.message('g1', 'bo', false)
    at.push(at.server.message('g1', 'bo', false))
    await at.wait()
    expect(at.asked.map(ids => [...ids!].sort())).toEqual([['g1', 'g1/a', 'g1/b']])
    expect(at.behind).toEqual(['g1'])
  })

  it('added to a group: none when the event brings my row, one by id when it says to read it', async () => {
    at.server.add('g3', 'group', null, false)
    at.server.add('g4', 'group', null, false)
    await standing()
    at.push(at.server.join('g3'))
    await at.wait()
    expect(at.asked).toEqual([])
    await at.stand()
    at.asked.length = 0
    at.push(at.server.join('g4', true))
    await at.wait()
    expect(at.asked).toEqual([['g4']])
    expect(at.names()).toContain('g4')
  })
})

describe('a read that fails', () => {
  it('the whole list: 1, 2, 5, 10, 30 s, whatever is pushed meanwhile, and what is pushed shows', async () => {
    await standing()
    at.fail.whole = 1_000
    void at.list.refresh().catch(() => undefined)
    for (let second = 0; second < 60; second += 1) {
      for (let n = 0; n < 10; n += 1) at.push(at.server.message('g1', 'bo', true))
      await at.wait(1_000)
    }
    expect(at.asked.length).toBeLessThanOrEqual(6)
    expect(at.table.get('g1')!.tail.at(-1)!.seq).toBe(600)
    expect(at.states).toContain('failed')
  })

  it('one conversation that never answers holds up no other, and those that failed together go again together', async () => {
    await standing()
    at.fail.ids.add('g1')
    at.server.message('g1', 'bo', false)
    at.push(at.server.message('g1', 'bo', false))
    await at.wait()
    at.server.message('g2', 'bo', false)
    at.push(at.server.message('g2', 'bo', false))
    await at.wait()
    expect(at.asked.map(ids => [...ids!].sort())).toEqual([['g1', 'g1/a', 'g1/b'], ['g2', 'g2/a']])
    await at.wait(3_100)
    expect(at.asked.slice(2).map(ids => [...ids!].sort())).toEqual([['g1', 'g1/a', 'g1/b'], ['g1', 'g1/a', 'g1/b']])
  })

  it('an event that names nothing: the whole list, on the clock', async () => {
    await standing()
    for (let n = 0; n < 50; n += 1) at.listeners.get(`user:${ME}`)!.onEvent({}, 'list')
    await at.wait(900)
    expect(at.asked).toEqual([])
    await at.wait(200)
    expect(at.asked).toEqual([null])
  })

  it('a person who asks hears that it failed', async () => {
    await standing()
    at.fail.ids.add('g1')
    await expect(at.list.readNow(['g1'])).rejects.toThrow('no answer')
    at.fail.whole = 1
    await expect(at.list.refresh()).rejects.toThrow('no answer')
  })
})

describe('what is announced', () => {
  it('a push once; a read never; a topic of my group I am not in never', async () => {
    at.server.add('g2/other', 'topic', 'g2', false)
    await standing()
    const sent = at.server.message('g1', 'bo', true)
    at.push(sent); at.push(sent)
    at.push(at.server.message('g2/other', 'bo', false))
    expect(at.announced.filter(({ first }) => first).map(({ id, message }) => [id, message.seq])).toEqual([['g1', 1]])
    at.server.message('dm1', 'bo', true)
    await at.list.refresh()
    expect(at.announced.filter(({ first }) => first)).toHaveLength(1)
  })
})

describe('whether its messages stay, once it is out of my list', () => {
  const outcome = () => Object.fromEntries(at.decided)

  it('removed from a group while online: gone with its topics, its channel left, nothing asked', async () => {
    await standing()
    at.push(at.server.leave('g1', 'removed'))
    await at.wait()
    expect(outcome()).toEqual({ g1: false, 'g1/a': false, 'g1/b': false })
    expect(at.asks).toEqual([])
    expect(at.listeners.has(HEAD('g1'))).toBe(false)
  })

  it.each([false, true])('the same while away (started again: %s): asked once each, the same end', async (restarted) => {
    await standing()
    if (restarted) {
      const stored = at.table.all(), { server } = at
      at.list.stop()
      at = client()
      Object.assign(at.server, server)
      at.table.restore(stored)
    } else { at.fall(); at.link.os(false) }
    at.server.leave('g1', 'removed'); at.server.close('dm1'); at.server.archive('g2/a')
    if (restarted) at.list.start()
    else at.link.os(true)
    await at.wait()
    await at.stand()
    expect(outcome()).toEqual({ g1: false, 'g1/a': false, 'g1/b': false, dm1: true, 'g2/a': false })
    expect(at.asks.sort()).toEqual(['seat dm1', 'seat g1', 'topics g2'])
  })

  it('a closed direct chat, an archived group and its topics: kept', async () => {
    await standing()
    at.push(at.server.close('dm1'))
    at.push(at.server.archive('g1'))
    await at.wait()
    expect(outcome()).toEqual({ dm1: true, g1: true, 'g1/a': true, 'g1/b': true })
  })

  it('it could not be asked: nothing is given up, and it is asked again', async () => {
    await standing()
    at.fall(); at.link.os(false)
    at.server.leave('g1', 'left')
    at.fail.asks = 1
    at.link.os(true)
    await at.wait()
    expect(at.decided).toEqual([])
    expect(at.list.isUndecided('g1')).toBe(true)
    await at.wait(1_100)
    expect(outcome()).toMatchObject({ g1: false })
  })

  it('a group refuses its channel: read once, and left if I am out of it; the rest of the wave is read all the same', async () => {
    await standing()
    at.fall([HEAD('g1')])
    at.server.leave('g1', 'removed')
    await at.stand([HEAD('g1')])
    expect(outcome()).toEqual({ g1: false, 'g1/a': false, 'g1/b': false })
    expect(at.listeners.has(HEAD('g1'))).toBe(false)
    expect(at.asked).toHaveLength(1)
  })

  it('refused while I am still in it: asked about once, not at every try', async () => {
    await standing()
    at.fall([HEAD('g1')])
    await at.stand([HEAD('g1')])
    await at.stand([HEAD('g1')])
    await at.stand([HEAD('g1')])
    expect(at.asked).toHaveLength(1)
    expect(at.listeners.has(HEAD('g1'))).toBe(true)
  })

  it('an answer cut short takes nothing away', async () => {
    await standing()
    const whole = at.server.myList
    at.server.myList = ids => ({ ...whole(ids), rows: [], complete: false })
    await expect(at.list.refresh()).rejects.toThrow()
    expect(at.names()).toHaveLength(7)
    expect(at.asks).toEqual([])
    expect(at.listeners.size).toBe(3)
  })
})

describe('a whole read answered after a later one (冷审 12-12)', () => {
  /** Away; something happens on the server; back: the first whole read is held, the conversation is closed, and the read
   * after the joins answers first. Then the held one comes. */
  async function late(change: () => void) {
    await standing()
    at.fall(); at.link.os(false)
    change()
    at.holding(true); at.link.os(true); await at.wait()
    at.server.close('dm1')
    at.holding(false); await at.stand()
    expect(at.names()).not.toContain('dm1')
    for (const answer of at.held.splice(0)) answer()
    await at.wait(60_000)
  }

  it('a known direct conversation pinned (its list number up) and then closed: the older answer brings nothing back', async () => {
    await late(() => at.server.settings('dm1', { pinned: true }))
    expect(at.names()).not.toContain('dm1')
    expect(at.asked).toEqual([null, null])
  })

  it('only a message meanwhile (its list number the same): it stays out, as before', async () => {
    await late(() => at.server.message('dm1', 'bo', false))
    expect(at.names()).not.toContain('dm1')
  })

  it('one never seen before, closed the same way: out, as before', async () => {
    await standing()
    at.fall(); at.link.os(false)
    at.server.add('ghost', 'dm')
    at.holding(true); at.link.os(true); await at.wait()
    at.server.close('ghost')
    at.holding(false); await at.stand()
    for (const answer of at.held.splice(0)) answer()
    await at.wait(60_000)
    expect(at.names()).not.toContain('ghost')
  })

  it('the older answer dropped: what the later one started holds, nothing is owed, and a group head still finds its gap', async () => {
    await late(() => at.server.settings('dm1', { pinned: true }))
    expect(at.table.owed()).toEqual([])
    expect(at.table.isCurrent('g1')).toBe(true)
    at.asked.length = 0
    at.server.message('g1', 'bo', false) // its head event is lost
    at.push(at.server.message('g1', 'bo', false))
    await at.wait(60_000)
    expect(at.asked).toEqual([['g1', 'g1/a', 'g1/b']]) // its group alone, as a lost head always reads it
  })
})

describe('one I just opened, then read by id (冷审 12-12)', () => {
  /** One I just made or joined here: its row drawn at once, before the server's. */
  const openedRow = (id: string) => readMyList(at.server.myList([id])).rows.find(row => row.id === id)!

  it('a group just opened, its leave missed, its head refused, and read by id with no row: asked about, taken out, let go', async () => {
    await standing()
    at.server.add('g3', 'group') // the event that lists it is not pushed
    at.table.write([{ kind: 'opened', row: openedRow('g3') }])
    await at.wait()
    expect(at.listeners.has(HEAD('g3'))).toBe(true)
    at.server.leave('g3', 'removed') // missed as well
    await at.stand([HEAD('g3')])
    await at.wait(5_000)
    expect(at.asked).toContainEqual(['g3'])
    expect(at.names()).not.toContain('g3')
    expect(at.asks).toContain('seat g3')
    expect(at.decided).toContainEqual(['g3', false])
    expect(at.listeners.has(HEAD('g3'))).toBe(false)
  })
})

describe('what the list reads on its own waits for the link (冷审 12-12)', () => {
  it('a row a push left in doubt, the OS offline before its read goes: nothing is sent; back, it is read once', async () => {
    await standing()
    at.push(at.server.message('g1', 'bo', false)); await at.wait()
    at.push(at.server.remove('g1', 0))
    at.link.os(false)
    await at.wait(1_000)
    expect(at.asked).toEqual([])
    at.link.os(true)
    await at.wait(1_000)
    expect(at.asked.filter(ids => ids?.includes('g1'))).toHaveLength(1)
  })

  it('one to be read by id while the link is down: not sent until it is back', async () => {
    await standing()
    at.link.os(false)
    at.table.write([{ kind: 'sought', ids: ['g1'] }]); at.list.pay()
    await at.wait(1_000)
    expect(at.asked).toEqual([])
  })

  it('what the person asks for goes while the link is down, once', async () => {
    await standing()
    at.link.os(false)
    await at.list.readNow(['g1']).catch(() => undefined)
    expect(at.asked).toEqual([['g1']])
  })
})

describe('a read by id answered after a later read said it is not in my list (冷审 12-12)', () => {
  it('read by id when it was pinned, then closed and a whole read without it: the older answer does not list it again', async () => {
    await standing()
    at.server.settings('dm1', { pinned: true })
    at.holding(true)
    at.table.write([{ kind: 'sought', ids: ['dm1'] }]); at.list.pay()
    await at.wait(20)
    at.fall(); at.link.os(false); at.server.close('dm1')
    at.holding(false); at.link.os(true); await at.wait(); await at.stand()
    expect(at.names()).not.toContain('dm1')
    for (const answer of at.held.splice(0)) answer()
    await at.wait(60_000)
    expect(at.names()).not.toContain('dm1')
  })

  it('read by id because its row came without a value, then closed and a whole read without it: not listed again', async () => {
    await standing()
    at.push(at.server.message('dm1', 'bo', false)); await at.wait(10)
    const [row] = at.server.remove('dm1', 0)
    delete (row!.payload as { row?: unknown }).row
    ;(row!.payload as { read?: boolean }).read = true
    at.holding(true); at.push([row!]); await at.wait(20)
    expect(at.asked).toEqual([['dm1']])
    at.fall(); at.link.os(false); at.server.close('dm1')
    at.holding(false); at.link.os(true); await at.wait(); await at.stand()
    expect(at.names()).not.toContain('dm1')
    for (const answer of at.held.splice(0)) answer()
    await at.wait(60_000)
    expect(at.names()).not.toContain('dm1')
  })

  it('out by a whole read, then a pushed row that lists it again: it is listed (a push is later than any read)', async () => {
    await standing()
    const row = readMyList(at.server.myList(['dm1'])).rows[0]!
    at.fall(); at.link.os(false); at.server.close('dm1')
    at.link.os(true); await at.wait(); await at.stand()
    expect(at.names()).not.toContain('dm1')
    at.table.write([{ kind: 'row', row }]) // as the user channel's row event writes it
    await at.wait(1_000)
    expect(at.names()).toContain('dm1')
  })
})
