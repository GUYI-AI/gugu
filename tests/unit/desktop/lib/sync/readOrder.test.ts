// @vitest-environment node
// Reads answered out of the order they were sent in: which of two says whether a conversation is in my list (冷审 Q759, 统筹 12-12).
// The harness (client()) and the 14 cases from 'unknown DM first joined…' to 'known group: ID pending…' are the review's own
// probes, assertions unchanged. Changed: its console dumps removed; its two helpers re-laid (same steps); an unused HEAD
// helper removed. The cases after them are this branch's.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
    delayNextID(){let f!:()=>void;beforeSnapshot=new Promise<void>(r=>f=r);return ()=>f()},
    hang: false, giveUp() { for (const end of hung.splice(0)) end() },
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

/** The link lost and back: `meanwhile` happens on the server, the reads held so far go on being held. */
async function loseAndRegain(meanwhile: () => unknown) {
  at.fall(); at.link.os(false); meanwhile(); at.holding(false)
  at.link.os(true); await at.wait(); await at.stand()
}
async function release() {
  for (const answer of at.held.splice(0)) answer()
  await at.wait(60_000)
}
const byId = (id: string) => at.asked.filter(ids => ids?.includes(id)).length

it('unknown DM first joined via read:true, ID captured, newer whole lacks it, older ID returns',async()=>{
 await standing()
 at.server.add("g","dm",null,false)
 at.holding(true);at.push(at.server.join("g",true));await at.wait(20)
 expect(at.asked).toEqual([["g"]])
 await loseAndRegain(()=>at.server.close("g"))
 expect(at.names()).not.toContain("g")
 await release();
 expect(at.names()).not.toContain("g")
})
it('absent twice: group out, joined read:true, held ID, out again across break, old ID arrives',async()=>{
 await standing()
 await loseAndRegain(()=>at.server.leave('g1','left'))
 
 at.holding(true);at.push(at.server.join('g1',true));await at.wait(20)
 expect(at.asked.at(-1)).toEqual(["g1"])
 await loseAndRegain(()=>at.server.leave('g1','left'))
 expect(at.names()).not.toContain('g1')
 await release();await at.stand(['chat:g1:head']);await at.wait(1000);
 expect(at.names()).not.toContain("g1")
})
it('DM unlisted, real reopen via read:true, closed again across break',async()=>{
 await standing()
 await loseAndRegain(()=>at.server.close('dm1'))
 const dm=at.server.chats.get('dm1')!
 dm.closed=false;dm.list_v++
 at.holding(true)
 at.push([{channel:'user:'+ME,event:'list',payload:{chat_id:'dm1',kind:'joined',read:true,list_v:String(dm.list_v)}}]);await at.wait(20)
 expect(at.asked.at(-1)).toEqual(["dm1"])
 await loseAndRegain(()=>at.server.close('dm1'))
 expect(at.names()).not.toContain('dm1')
 await release();
 expect(at.names()).not.toContain("dm1")
})
it('real rejoin: old ID held after snapshot, missing newer whole then read:true push before release',async()=>{
 await standing()
 at.holding(true);const req=at.list.readNow(["g1"])
 await loseAndRegain(()=>at.server.leave('g1','left'))
 at.push(at.server.join("g1",true));await at.wait(100);await at.stand();await release();await req;
 expect(at.names()).toContain("g1")
})
it('held by-id predates actual rejoin; newer whole omitted, new row pushed before release',async()=>{
 await standing()
 at.holding(true);const req=at.list.readNow(["g1"])
 await loseAndRegain(()=>at.server.leave('g1','left'))
 at.push(at.server.join("g1"));await at.wait(100);await at.stand();await release();await req;
 expect(at.names()).toContain("g1")
})
it('link/manual readNow, brand new id no cell before newest whole', async()=>{
 await standing()
 at.server.add("fresh","dm");at.holding(true)
 const r=at.list.readNow(["fresh"]);await at.wait(10)
 await loseAndRegain(()=>at.server.close("fresh"))
 expect(at.names()).not.toContain("fresh")
 await release();await r;
 expect(at.names()).not.toContain("fresh")
})
for (const signal of ['row','read','none'] as const) it('rejoin during delayed request, server execution after missing whole; push='+signal,async()=>{
 await standing()
 const go=at.delayNextID()
 at.table.write([{kind:'sought',ids:['g1']}]);at.list.pay()
 await at.wait(20);expect(at.asked).toEqual([['g1']])
 await loseAndRegain(()=>at.server.leave("g1","left"))
 expect(at.names()).not.toContain("g1")
 const events=at.server.join("g1",signal==='read')
 if(signal!=='none')at.push(events)
 go();await at.wait(10);await at.stand();await at.wait(60000)
 
 expect(at.names()).toContain("g1")
})
it("first ID at missing time, newer whole includes no ID, then valid push is not lost",async()=>{
 await standing()
 at.server.add('brand','dm',null,false)
 at.holding(true);at.push(at.server.join("brand",true));await at.wait(10)
 await loseAndRegain(()=>at.server.close('brand'))
 const c=at.server.chats.get('brand')!
 c.seat=null;c.closed=false
 at.push(at.server.join('brand'))
 await release();
 expect(at.names()).toContain("brand")
 expect(at.table.get('brand')?.listed?.v).toBe("3")
})
for(const reply of ['same','first'] as const) it('brand new DM: whole sent after link read; push arrives, same-version older ID must not roll back membership clock '+reply,async()=>{
 await standing()
 const go=at.delayNextID()
 const r=at.list.readNow(['dm3']);await at.wait(1)
 at.holding(true);const empty=at.list.refresh();await at.wait(2)
 at.holding(false)
 const msg=at.server.add('dm3','dm')
 if(reply==='first'){go();await r} 
 at.push(msg);await at.wait(1);
 if(reply==='same'){go();await r}
 
 await release();await empty;
 expect(at.names()).toContain('dm3')
})
it('known group: ID pending, whole misses it, rejoin full push, same-version ID, then missing whole',async()=>{
 await standing()
 const go=at.delayNextID()
 at.fall(['chat:g1:head']);await at.stand();await at.wait(10)
 at.fall();at.link.os(false);at.server.leave('g1','left')
 at.holding(true);at.link.os(true);await at.wait();await at.stand()
 at.holding(false)
 at.push(at.server.join("g1"))
 go();await at.wait(5);
 await release();await at.stand();await at.wait(5000);
 expect(at.names()).toContain('g1')
})

describe('what an ordered return costs', () => {
  it('back after a break with nothing out of order: the two whole reads, and no read by id', async () => {
    await standing()
    await loseAndRegain(() => at.server.message('g1', 'bo', false))
    await at.wait(60_000)
    expect(at.asked).toEqual([null, null])
  })

  it('a rejoin whose push was never sent: one read by id settles it, and no second one follows', async () => {
    await standing()
    const go = at.delayNextID()
    at.table.write([{ kind: 'sought', ids: ['g1'] }]); at.list.pay()
    await at.wait(20)
    await loseAndRegain(() => at.server.leave('g1', 'left'))
    at.server.join('g1') // no push
    go(); await at.wait(10); await at.stand(); await at.wait(60_000)
    const reads = byId('g1')
    expect(at.names()).toContain('g1')
    await at.wait(120_000)
    expect(byId('g1')).toBe(reads)
    // The delayed one, the one that settles it, and the one its head channel brings when it stands (as for any group joined).
    expect(reads).toBe(3)
  })
})

describe('one never listed, read by id twice out of order (统筹 12-12)', () => {
  /** A read by id for `nv` sent first and answered from a later moment (it is seated by then); one sent after it
   * answered first that it is not in my list. */
  async function outOfOrder() {
    await standing()
    at.server.add('nv', 'dm', null, false)
    const go = at.delayNextID()
    const first = at.list.readNow(['nv'])
    await at.wait(1)
    await at.list.readNow(['nv'])
    expect(at.names()).not.toContain('nv')
    at.server.join('nv') // seated, no push
    return { go, first }
  }

  // `readNow` does its own confirmation before it returns (after Q770): listed when `first` returns, not after.
  it('the earlier read\'s row after the later read\'s "not there": not listed on it; read once more, and it is listed', async () => {
    const { go, first } = await outOfOrder()
    go(); await first
    expect(at.names()).toContain('nv')
    await at.wait(60_000)
    expect(at.names()).toContain('nv')
    expect(byId('nv')).toBe(3)
  })

  // The read that settles it is `first`'s own confirmation now (after Q770): held, so it is gone before that read's answer.
  it('the same, and gone again before the read that settles it: not listed, and not read again', async () => {
    const { go, first } = await outOfOrder()
    go(); const settle = at.delayNextID()
    await at.wait(1)
    at.server.close('nv')
    settle(); await first
    expect(at.names()).not.toContain('nv')
    await at.wait(60_000)
    expect(at.names()).not.toContain('nv')
    const reads = byId('nv')
    await at.wait(120_000)
    expect([reads, byId('nv')]).toEqual([3, 3])
  })

  it('one read by id alone, answered with its row: listed at once, nothing more read', async () => {
    await standing()
    at.server.add('nv', 'dm')
    await at.list.readNow(['nv'])
    expect(at.names()).toContain('nv')
    await at.wait(60_000)
    expect(byId('nv')).toBe(1)
  })
})

it('a cold start: its first whole read lists what it has, with no read by id to confirm it', async () => {
  at.list.start()
  await at.wait()
  await at.stand()
  await at.wait(60_000)
  expect(at.asked).toEqual([null, null])
  expect(at.names()).toHaveLength(7)
})
