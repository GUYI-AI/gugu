// @vitest-environment node
// Probes of the fifth independent review (Q818) of the list's reads, moved here as they were: the client is the
// fourth review's (readOrderCrossed.test.ts) with `holdWhole`, which holds whole reads alone. The second case is the
// review's P2: online, with the whole list owed, a conversation named by a caller is still confirmed before it returns.
// Dropped only the unused `describe` import, which the source lint refuses.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClock, readsMayChange } from '../../../../../apps/desktop/src/lib/connection/clock'
import { createLink } from '../../../../../apps/desktop/src/lib/connection/link'
import type { ChannelState } from '../../../../../apps/desktop/src/lib/connection/channels'
import { createCellTable } from '../../../../../apps/desktop/src/lib/sync/cells'
import { createListRead, type Announced } from '../../../../../apps/desktop/src/lib/sync/listRead'
import { createServer, ME, type Sent } from './server'

/** The list's reads, over a server model and channels that stand, fall and refuse when the test says so. */
function client() {
  const server = createServer()
  const link = createLink({ online: true, expired: () => false, onCredential: () => undefined })
  const clock = createClock(() => link.state() === 'up' && !link.writing(),undefined,readsMayChange(link))
  link.onReadAgain(clock.wake)
  type Listener = { onEvent: (payload: unknown, event: string) => void; onState?: (state: ChannelState) => void }
  const listeners = new Map<string, Listener>(), standing = new Set<string>(), settledListeners = new Set<(topics: readonly string[]) => void>()
  let settled = false
  const asked: Array<readonly string[] | null> = [], asks: string[] = [], announced: Announced[] = [], decided: Array<[string, boolean]> = []
  const behind: string[] = [], states: unknown[] = []
  /** What my_list does instead of answering. */
  const fail = { whole: 0, ids: new Set<string>(), asks: 0 }
  const held: Array<() => void> = []
  let beforeSnapshot: Promise<void> | null = null
  let hold = false
  /** Reads that will never be answered, until they are given up. */
  const hung: Array<() => void> = []
  const table = createCellTable(ME, group => behind.push(group))
  const list = createListRead({
    viewerId: ME, table, link, clock,
    connection: {
      listen(topic, _event, onEvent, onState) { listeners.set(topic, { onEvent, onState }); return () => { listeners.delete(topic); standing.delete(topic) } },
      settled: () => settled && !link.writing(),
      onSettled(listener) { settledListeners.add(listener); return () => { settledListeners.delete(listener) } },
    },
    server: {
      async myList(ids) {
        asked.push(ids)
        if (ids ? ids.some(id => fail.ids.has(id)) : fail.whole-- > 0) throw new Error('no answer')
        if (self.hang) await new Promise<void>((_resolve, reject) => hung.push(() => reject(new Error('timed out'))))
        if(ids && beforeSnapshot){const once=beforeSnapshot;beforeSnapshot=null;await once}
        const answer = structuredClone(server.myList(ids)) // as it was sent: the model goes on
        if (hold || (!ids && self.holdWhole)) await new Promise<void>(resolve => held.push(resolve))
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
    delayNextID(){let f!:()=>void;beforeSnapshot=new Promise<void>(r=>f=r);return ()=>f()},
    holdWhole: false, hang: false, giveUp() { for (const end of hung.splice(0)) end() },
    server, link, clock, table, list, asked, asks, announced, decided, behind, states, fail, held, listeners, wait,
    holding(on: boolean) { hold = on },
    /** Every channel wanted is answered, and the wave is over. */
    async stand(refused: readonly string[] = []) {
      const topics = [...listeners.keys()].filter(topic => !standing.has(topic))
      say(topics.filter(topic => !refused.includes(topic)), 'stood')
      say(refused, 'refused')
      settled = true
      if(!link.writing()) for (const listener of settledListeners) listener(topics); else link.onRead(()=>{for(const listener of settledListeners)listener(topics)})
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

it('a waiting visible navigation remains pending while confirmation is in flight, including after link drops', async () => {
  await standing()
  at.server.add('ui', 'dm', null, false)
  const resumeFirst = at.delayNextID()
  let result: 'pending' | 'opened' | 'not-found' | 'failed' = 'pending'
  const navigation = at.list.readNow(['ui']).then(() => {
    result = at.names().includes('ui') ? 'opened' : 'not-found'
  }, () => { result = 'failed' })
  await at.wait()
  await at.list.readNow(['ui'])
  at.server.join('ui')
  resumeFirst()
  const resumeConfirmation = at.delayNextID()
  await at.wait()
  expect(at.asked).toEqual([['ui'], ['ui'], ['ui']])
  expect(result).toBe('pending')
  expect(at.names()).not.toContain('ui')
  // An ordinary independent read and timers are not held by this navigation.
  await at.list.readNow(['dm1'])
  expect(at.names()).toContain('dm1')
  at.fall()
  at.link.os(false)
  await at.wait(29_000)
  expect(result).toBe('pending')
  resumeConfirmation()
  await navigation
  expect(result).toBe('opened')
})

it('Q818: online readNow should not report a false absence just because a whole reconciliation is in flight', async () => {
  await standing()
  at.server.add('rejoin', 'dm', null, false)
  const resumeFirst = at.delayNextID()
  const first = at.list.readNow(['rejoin'])
  await at.wait()
  await at.list.readNow(['rejoin'])
  expect(at.names()).not.toContain('rejoin')
  at.server.join('rejoin')
  at.holdWhole = true
  at.fall()
  at.link.os(false)
  at.link.os(true)
  await at.wait()
  await at.stand()
  expect(at.link.state()).toBe('up')
  expect(at.table.owed()).toBe('all')
  resumeFirst()
  await first
  const atReturn = at.names().includes('rejoin')
  const readsAtReturn = at.asked.filter(ids => ids?.includes('rejoin')).length
  for (const resolve of at.held.splice(0)) resolve()
  await at.wait(5)
  expect(at.names()).toContain('rejoin')
  console.log(JSON.stringify({ atReturn, readsAtReturn, asked: at.asked, afterWhole: at.names().includes('rejoin') }))
  expect(atReturn).toBe(true)
})

// Not of Q818 (asked for with it): the control. The whole list is owed, the named conversation is plain: nothing to confirm.
it('the whole list owed and the named conversation plain: no confirmation read, and it returns with the row', async () => {
  await standing()
  at.server.add('plain', 'dm')
  at.holdWhole = true
  at.fall()
  at.link.os(false)
  at.link.os(true)
  await at.wait()
  await at.stand()
  expect(at.table.owed()).toBe('all')
  await at.list.readNow(['plain'])
  expect(at.names()).toContain('plain')
  expect(at.asked.filter(ids => ids?.includes('plain'))).toEqual([['plain']])
  for (const resolve of at.held.splice(0)) resolve()
  await at.wait(5)
})
