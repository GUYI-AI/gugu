// @vitest-environment node
// Probes of the quick check after the fifth independent review (Q825) of the list's reads, moved here as they were except
// for what it does not use, which the source lint refuses: the `describe` import and the `HEAD`, `dump`, `loseAndRegain`,
// `release` and `reads` helpers. The client is the fourth review's
// (readOrderCrossed.test.ts) with `rejectOne` / `heldCount` over hung reads. The first case is the check's P2: one call
// naming two conversations must not take over, for an id, one confirmation after another that fails.
import { readMyList } from '../../../../../apps/desktop/src/lib/sync/listAnswers'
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
    rejectOne(){hung.shift()!()}, heldCount(){return hung.length},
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
function reopenDM(id:string, read=true) {
 const dm=at.server.chats.get(id)!
 dm.closed=false;dm.list_v++
 return [{channel:'user:'+ME,event:'list',payload:{chat_id:id,kind:'joined',list_v:String(dm.list_v),...(read?{read:true}:{row:structuredClone(at.server.myList([id]).rows[0])})}}]
}
it('Q825: a mixed foreground call must not chase newly failed confirmations forever',async()=>{
  await standing()
  at.server.add('X','dm');at.server.add('Y','dm')
  const tasks:Promise<void>[]=[]
  async function next(id:string) {
    // Separate caller's deferred first answer races a newer full read lacking id.
    const go=at.delayNextID()
    tasks.push(at.list.readNow([id]).catch(()=>undefined))
    at.server.close(id)
    await at.list.refresh()
    reopenDM(id)
    at.hang=true
    go()
    await at.wait(5)
    at.hang=false
  }
  await next('X')
  expect(at.heldCount()).toBe(1)
  let status='pending'
  const mixed=at.list.readNow(['X','Y']).then(()=>{status='returned'},()=>{status='failed'})
  const history=[]
  for(let i=0;i<12;i++) {
    await next(i%2?'X':'Y')
    expect(at.heldCount()).toBe(2)
    await at.wait(9_980)
    at.rejectOne()
    await at.wait(15)
    history.push({sec:10*(i+1),held:at.heldCount(),status,reads:at.asked.length})
    if(status!=='pending')break
  }
  const atEnd=status
  at.giveUp()
  await at.wait(2)
  await mixed
  await Promise.all(tasks)
  console.log('Q825 mixed',JSON.stringify({history,afterQuiet:status,link:at.link.state(),asked:at.asked}))
  expect(atEnd).not.toBe('pending')
})
it('Q825: local monotonic ordering survives a wall clock rollback; equal only after restore forgets both',async()=>{
  await standing()
  const seen=(t:typeof at.table)=>{const c=t.get('dm1')!;return [c.soughtAt,c.readAt,t.unsettled(['dm1']).length]}
  const earlier=at.table.send()
  at.table.write([{kind:'sought',ids:['dm1']}])
  const s=seen(at.table)
  expect(s[2]).toBe(1)
  vi.setSystemTime(Date.now()-86_400_000)
  at.table.write([{kind:'read',asked:['dm1'],rows:readMyList(at.server.myList(['dm1'])).rows,sent:earlier}])
  const stale=seen(at.table)
  expect(stale[2]).toBe(1)
  const t=createCellTable(ME,()=>undefined)
  t.restore(structuredClone(at.table.all()))
  expect(seen(t)).toEqual([0,0,0])
  t.write([{kind:'sought',ids:['dm1']}])
  expect(seen(t)).toEqual([1,0,1])
  const sent=t.send()
  t.write([{kind:'read',asked:['dm1'],rows:readMyList(at.server.myList(['dm1'])).rows,sent}])
  expect(seen(t)).toEqual([1,2,0])
  await at.list.readNow(['dm1'])
  const fresh=seen(at.table)
  console.log('Q825 clock',JSON.stringify({s,stale,fresh,restored:seen(t)}))
  expect(fresh[2]).toBe(0)
})

// Not of Q825 (asked for with it): the ruling's failing side. Each id of one call waits for at most one confirmation it
// did not send; when that fails, the call fails with it and sends nothing of its own. The answering side, confirmations
// that answer ending the call with no request more, is readOrderCrossed.test.ts "mixed waiting / sent / failed".
it('one call naming two conversations: a confirmation it waits for fails, and the call fails with it, sending nothing more', async () => {
  await standing()
  at.holding(true)
  const whole = at.list.refresh()
  at.server.add('x', 'dm'); at.server.add('y', 'dm')
  const x = at.list.readNow(['x']).catch(() => undefined)
  const y = at.list.readNow(['y']).catch(() => undefined)
  at.held.shift()!(); await whole
  at.holding(false); at.hang = true
  at.held.shift()!(); at.held.shift()!(); await at.wait(10) // both first answers are unsure: both confirmations hang
  const byId = (id: string) => at.asked.filter(ids => ids?.includes(id)).length
  expect([byId('x'), byId('y'), at.heldCount()]).toEqual([2, 2, 2])
  let result = 'pending'
  const both = at.list.readNow(['x', 'y']).then(() => { result = 'returned' }, (error: Error) => { result = error.message })
  await at.wait(10)
  expect([byId('x'), byId('y'), result]).toEqual([2, 2, 'pending'])
  at.hang = false
  at.giveUp(); await both
  expect([result, byId('x'), byId('y')]).toEqual(['timed out', 2, 2])
  await x; await y
})
