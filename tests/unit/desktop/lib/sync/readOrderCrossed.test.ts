// @vitest-environment node
// Probes of the fourth independent review (Q770) of the list's reads, moved here as they were except where said below.
// C8: a run of fresh conflicts, each a new one, takes a bounded number of reads by id; that bound is known and kept, not
// pressed down. The bound 13 (3 + 2 per overlap) was the original's; see C8 below for this tree's.
//
// Changed after Q770, for one reason: `readNow` now does its own confirmation read before it returns (a caller takes an
// empty answer for "cannot be opened"), and the originals expected that read after it returned, from the list's own
// clock. Only the order of steps and middle assertions moved; where a final count differs, it is said why.
//   - C8 (original :174-191): after `await first` the original asserted 'n' not listed (:180); it is listed now, by the
//     confirmation inside `first`. The original's loop held that confirmation with `delayNextID` and overlapped it with
//     a new lack and a reopen; here each round holds a read by id instead, overlaps it with a newer lack the same way,
//     and the reopen is then confirmed inside that read: 3 reads a round, not 2. Totals 3 / 6 / 18 for 0 / 1 / 5
//     rounds (original 3 / 5 / 13); still bounded, and still none more in the 120 s after.
//   - C11 (original :216-227): `await q` came while its confirmation was held; it comes after the release now.
//   - C19 (original :302-314): the same; `await first` comes after the release.
// Also dropped: the original's unused `HEAD` helper (:78), which the source lint refuses.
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
const dump=(t:string,id="g")=>{
 const c=at.table.get(id)
 console.log(t, JSON.stringify({id,returned:at.names().includes(id),current:at.table.isCurrent(id),owed:at.table.owed(),server:!!at.server.myList([id]).rows.length,listed:c?.listed,readAt:c?.readAt,soughtAt:c?.soughtAt,asked:at.asked,decided:at.decided,through:c?.base?.list_v}))
}
async function loseAndRegain(fn:()=>unknown){
 at.fall(); at.link.os(false); fn(); at.holding(false)
 at.link.os(true);await at.wait();await at.stand()
}
async function release(){
 for(const f of at.held.splice(0))f()
 await at.wait(60000)
}
const reads = (id: string) => at.asked.filter(x => x?.includes(id)).length
function reopenDM(id:string, read=true) {
 const dm=at.server.chats.get(id)!
 dm.closed=false;dm.list_v++
 return [{channel:'user:'+ME,event:'list',payload:{chat_id:id,kind:'joined',list_v:String(dm.list_v),...(read?{read:true}:{row:structuredClone(at.server.myList([id]).rows[0])})}}]
}
it('C1 versioned closed -> v3 reopen ID held -> offline v4 closed -> 2 missing wholes -> v3 returns',async()=>{
 await standing()
 at.push(at.server.close('dm1'))
 at.holding(true);at.push(reopenDM('dm1'));await at.wait(20)
 expect(at.asked).toEqual([['dm1']])
 await loseAndRegain(()=>at.server.close('dm1'));dump('C1 before','dm1')
 expect(at.names()).not.toContain('dm1')
 await release();dump('C1 after','dm1')
 expect(at.names()).not.toContain('dm1')
})
it('C2 versioned left -> v3 joined ID held -> offline left again -> 2 missing wholes -> v3 returns',async()=>{
 await standing()
 at.push(at.server.leave('g1','left'))
 at.holding(true);at.push(at.server.join('g1',true));await at.wait(20)
 expect(at.asked).toEqual([['g1']])
 await loseAndRegain(()=>at.server.leave('g1','left'));dump('C2 before','g1')
 expect(at.names()).not.toContain('g1')
 await release();dump('C2 before head refused','g1')
 await at.stand(['chat:g1:head']);await at.wait(60000);dump('C2 final','g1')
 expect(at.names()).not.toContain('g1')
})
it('C3 nominal miss despite other DM advancing',async()=>{
 await standing()
 at.server.close('dm1')
 at.holding(true);const req=at.list.readNow(['dm1'])
 at.push(at.server.settings('dm2',{pinned:true}));at.push(at.server.settings('dm2',{pinned:false}))
 at.holding(false);await release();await req;dump('C3','dm1')
 expect(at.names()).not.toContain('dm1');expect(reads('dm1')).toBe(1)
})
it('C4 reverse ambiguity: id row taken after whole sent but before actual missing snapshot delivered',async()=>{
 await standing()
 at.server.add('fresh','dm');at.holding(true)
 const q=at.list.readNow(['fresh']);at.server.close('fresh')
 const b=at.list.refresh(); at.holding(false)
 at.held.shift()!();await q;await at.wait(1);dump('C4 row','fresh')
 await release();await b;dump('C4 miss','fresh')
 expect(at.names()).not.toContain('fresh')
})
it('C5 two ordinary reconnect wholes, new contact first read captured while both in flight, no push',async()=>{
 await standing()
 at.fall(); at.link.os(false);at.server.add('fresh','dm');at.holding(true)
 at.link.os(true);await at.wait();at.server.close('fresh');await at.stand()
 expect(at.asked).toEqual([null,null])
 at.holding(false);at.held.shift()!();await at.wait();dump('C5 first','fresh')
 await release();dump('C5 after','fresh')
 expect(at.names()).not.toContain('fresh')
})
it('C6 C5 reversed: later whole beats earlier without letting an unseen row in',async()=>{
 await standing()
 at.fall();at.link.os(false);at.server.add('fresh','dm');at.holding(true)
 at.link.os(true);await at.wait();at.server.close('fresh');await at.stand()
 expect(at.asked).toEqual([null,null])
 at.holding(false);at.held.pop()!();await at.wait();await release();dump('C6','fresh')
 expect(at.names()).not.toContain('fresh')
})
it('C7 10 normal reconnects, unrelated settings advancing, no extra ID read',async()=>{
 await standing()
 for(let i=0;i<10;i++)await loseAndRegain(()=>at.server.settings('dm2',{pinned:!(i%2)}))
 await at.wait(120000);dump('C7','dm2')
 expect(at.asked).toEqual(Array(20).fill(null))
})
for(const overlaps of [0,1,5]) it('C8 ambiguous confirmation behind newer absent: '+overlaps,async()=>{
 await standing()
 at.server.add('n','dm',null,false)
 let go=at.delayNextID()
 const first=at.list.readNow(['n']);await at.list.readNow(['n'])
 at.server.join('n');go();await first
 expect(at.names()).toContain('n') // original: not.toContain; the confirmation is inside `first` now
 for(let i=0;i<overlaps;i++){
   go=at.delayNextID();const held=at.list.readNow(['n']);await at.wait(10)
   expect(reads('n')).toBe(3+3*i+1)
   at.server.close('n');await at.list.readNow(['n'])
   reopenDM('n');go();await held
 }
 await at.wait(120000);dump('C8 '+overlaps,'n')
 expect(at.names()).toContain('n')
 const before=reads('n');await at.wait(120000)
 expect([reads('n'),before]).toEqual([3+3*overlaps,3+3*overlaps]) // original 3+2*overlaps: 3 reads a round, see the head
})
it('C9 wholeTakenAt & absentAt reset when a fresh table restores; old promise cannot touch new table',async()=>{
 await standing()
 for(let i=0;i<100;i++)at.table.send()
 await at.list.refresh();await at.list.readNow(['nv'])
 expect(at.table.get('nv')!.absentAt!).toBeGreaterThan(100)
 at.holding(true);const old=at.list.readNow(['nv'])
 const prev=at, stored=structuredClone(at.table.all());prev.list.stop()
 at=client();at.table.restore(stored)
 expect(at.table.get('nv')?.absentAt).toBeUndefined()
 at.server.add('nv','dm');at.server.add('other','dm')
 at.list.start();await at.wait();await at.stand()
 for(const f of prev.held)f();await old; await at.wait(120000);dump('C9','nv')
 expect(at.names()).toEqual(['nv','other']);expect(at.asked).toEqual([null,null])
})
it('C10 same table after break unknown id prior absence + first whole brings real row no extra reads',async()=>{
 await standing()
 await at.list.readNow(['nv'])
 const old=at.table.get('nv')!.absentAt!
 await loseAndRegain(()=>at.server.add('nv','dm'))
 await at.wait(60000);dump('C10','nv')
 expect(at.table.get('nv')!.listed!.at).toBeGreaterThan(old)
 expect(at.names()).toContain('nv')
 expect(at.asked).toEqual([['nv'],null,null])
})
it('C11 confirm answer is missing, state changed on a competing full push before it; later close still delivered',async()=>{
 await standing()
 at.server.add('new','dm');at.holding(true)
 const q=at.list.readNow(['new']);at.server.close('new');at.holding(false)
 await at.list.readNow(['new'])
 at.holding(true);at.held.shift()!();await at.wait(5)
 expect(reads('new')).toBe(3)
 at.push(reopenDM('new',false));at.holding(false);await release();await q;dump('C11 after reopen','new')
 expect(at.names()).toContain('new')
 at.push(at.server.close('new'));await at.wait(60000);dump('C11 close','new')
 expect(at.names()).not.toContain('new')
})
it('C12 fresh after normal adoption: strict read post-absence sees genuinely newer row', async()=>{
 await standing()
 at.server.close('dm1');await at.list.refresh()
 expect(at.names()).not.toContain('dm1')
 reopenDM('dm1');await at.list.readNow(['dm1']);await at.wait(60000);dump('C12','dm1')
 expect(at.names()).toContain('dm1');expect(at.asked).toEqual([null,['dm1']])
})
for (const changed of [true,false]) it('C13 reconnect known DM, earlier whole overlaps later correct absence; pin changed='+changed,async()=>{
 await standing();at.fall();at.link.os(false)
 if(changed)at.server.settings('dm1',{pinned:true})
 at.holding(true);at.link.os(true);await at.wait();at.server.close('dm1');await at.stand()
 expect(at.asked).toEqual([null,null])
 at.holding(false);at.held.shift()!();await at.wait();await release();dump('C13 '+changed,'dm1')
 expect(at.names()).not.toContain('dm1')
})
it('C14 C5 + old real message: listView publishes and persists closed chat after reconnect',async()=>{
 const {createListView}=await import('../../../../../apps/desktop/src/lib/sync/listView')
 let projected:string[]=[]
 const persisted=new Set<string>()
 const view=createListView({table:at.table,quote:async()=>[], publish:rows=>{projected=rows.map(r=>r.id)},
  store:cells=>{for (const [id,c] of cells)c?persisted.add(id):persisted.delete(id)}, keeps:id=>at.list.isUndecided(id)})
 await standing();at.fall();at.link.os(false)
 at.server.add('fresh','dm');at.server.message('fresh','bo',false)
 at.holding(true);at.link.os(true);await at.wait()
 at.server.close('fresh');await at.stand()
 at.holding(false);at.held.shift()!();await at.wait();await release()
 view.flush()
 console.log('C14 closed fresh', {published:projected.includes('fresh'),stored:persisted.has('fresh'),server:at.server.myList(['fresh']).rows.length})
 view.stop()
 expect([projected.includes('fresh'),persisted.has('fresh')]).toEqual([false,false])
})
it('C15 C1 with rows(id) while off list instead of read:true; full push held before break',async()=>{
 await standing()
 at.push(at.server.close('dm1'));await at.wait()
 reopenDM('dm1',false)
 at.holding(true);const q=at.list.readNow(['dm1']);await at.wait()
 await loseAndRegain(()=>at.server.close('dm1'))
 await release();await q;dump('C15','dm1')
 expect(at.names()).not.toContain('dm1')
})
it('C16 C1 control: stale row before newer explicit closed instead of unversioned whole',async()=>{
 await standing();at.push(at.server.close('dm1'))
 at.holding(true);at.push(reopenDM('dm1'));await at.wait(20)
 at.push(at.server.close('dm1'));at.holding(false);await release();dump('C16','dm1')
 expect(at.names()).not.toContain('dm1')
 expect(reads('dm1')).toBe(1)
})
it('C17 both overlapping missing and row answers across restart of transport can differ from opposite order',async()=>{
 await standing()
 at.fall();at.link.os(false);at.server.add('fresh','dm')
 at.holding(true);at.link.os(true);await at.wait();at.server.close('fresh');await at.stand()
 at.holding(false);at.held.shift()!();await at.wait();await release();dump('C17 before another break','fresh')
 await loseAndRegain(()=>{});await at.wait(60000);dump('C17 after another break','fresh')
 expect(at.names()).not.toContain('fresh')
})
it('C18 link caller: readNow finishes without row, next tick confirms a real new DM',async()=>{
 const {createListView}=await import('../../../../../apps/desktop/src/lib/sync/listView')
 const view=createListView({table:at.table,quote:async()=>[],publish:()=>{},store:()=>{},keeps:id=>at.list.isUndecided(id)})
 await standing();at.holding(true)
 const full=at.list.refresh()
 const msg=at.server.add('fresh','dm')
 const request=at.list.readNow(['fresh'])
 at.holding(false);at.held.shift()!();await full
 at.held.shift()!();await request
 view.flush()
 const immediate=view.rows().some(r=>r.id==='fresh')
 dump('C18 at await','fresh')
 await at.wait(10);view.flush()
 const later=view.rows().some(r=>r.id==='fresh')
 dump('C18 after confirmation','fresh')
 at.push(msg);await at.wait(60000)
 console.log('C18 query', {immediate,later,reads:reads('fresh')})
 view.stop();expect([immediate,later]).toEqual([true,true])
})
it('C19 no new state: one auto confirm already in flight, readNow can still issue a second same-ID RPC',async()=>{
 await standing()
 at.holding(true);const full=at.list.refresh()
 const msg=at.server.add('fresh','dm')
 const first=at.list.readNow(['fresh']);at.held.shift()!();await full;at.held.shift()!()
 await at.wait(10)
 expect(reads('fresh')).toBe(2)
 const again=at.list.readNow(['fresh']);await at.wait(1)
 const observed=reads('fresh')
 at.holding(false);await release();await first;await again;at.push(msg);await at.wait(60000)
 dump('C19','fresh')
 expect(observed).toBe(2)
})

// Not of Q770: how long `readNow` waits for a row it could not order. Its one confirmation read, and no more.
describe('readNow waits for one confirmation, and no longer', () => {
  /** A whole list that lacks `fresh` is taken first; the read by id that brings it was sent before it, so it is unsure.
   * Returns once that read by id is the one left held. */
  async function unsure(): Promise<{ request: Promise<void> }> {
    await standing()
    at.holding(true)
    const full = at.list.refresh()
    at.server.add('fresh', 'dm')
    const request = at.list.readNow(['fresh'])
    at.held.shift()!(); await full
    return { request }
  }

  it('the confirmation fails: the caller hears it', async () => {
    const { request } = await unsure()
    at.fail.ids.add('fresh')
    at.held.shift()!()
    await expect(request).rejects.toThrow('no answer')
    expect(reads('fresh')).toBe(2)
  })

  it('the link is down when the row comes: it returns without the confirmation', async () => {
    const { request } = await unsure()
    at.fall(); at.link.os(false)
    expect(at.link.state()).toBe('down')
    at.held.shift()!()
    await request
    expect(reads('fresh')).toBe(1)
  })

  it('the confirmation comes back unsure again: it returns, with no second round of its own', async () => {
    const { request } = await unsure()
    let readsAtReturn = -1
    void request.then(() => { readsAtReturn = reads('fresh') })
    at.held.shift()!(); await at.wait(1)
    expect(reads('fresh')).toBe(2) // the confirmation, held
    at.server.close('fresh')
    const full = at.list.refresh() // lacks it, and is taken before the confirmation's row comes
    at.held.pop()!(); await full
    at.held.shift()!(); await request
    expect(readsAtReturn).toBe(2)
    expect(at.table.owed()).toContain('fresh')
    at.holding(false); await release()
    expect(at.names()).not.toContain('fresh')
  })
  // Its confirmation is never answered, nor failed. This layer has no clock of its own for it: what ends it in the product
  // is the REST deadline of every /rest/v1 request (authBoundedFetch, REST_NETWORK_TIMEOUT_MS = 30 s; my_list is
  // /rest/v1/rpc/my_list), which fails it once as a TimeoutError (restRequestDeadline.test.ts, "fails a hung read once").
  // `giveUp` stands for that failure here.
  it('the confirmation hangs: the caller waits until the request fails, then hears it', async () => {
    const { request } = await unsure()
    at.hang = true
    let ended: string | null = null
    void request.then(() => { ended = 'returned' }, (error: Error) => { ended = error.message })
    at.held.shift()!(); await at.wait(120_000)
    expect([ended, reads('fresh')]).toEqual([null, 2])
    at.giveUp(); await at.wait(1)
    expect(ended).toBe('timed out')
  })
})

// From the fifth independent review (Q818), moved here as they were (the same client as the probes above).
// C8b: the original C8 overlap, a confirmation itself held and crossed by a newer lack, which C8 above no longer covers.
// C8b: explicitly hold the original confirmation, not a fresh readNow.
// While one is in flight, a second readNow on the same ID coalesces (C19), so deliver
// the same missing result via a whole-list read and let the next confirmation run.
for(const overlaps of [0,1,5]) it('C8b crossed confirmation vs newer missing whole: '+overlaps,async()=>{
 await standing()
 at.server.add('n','dm',null,false)
 const firstGo=at.delayNextID()
 let done=false
 const first=at.list.readNow(['n']).then(()=>{done=true})
 await at.list.readNow(['n'])
 at.server.join('n')
 let releaseNext=at.delayNextID()
 firstGo()
 await at.wait(10)
 expect([done,reads('n'),at.names().includes('n')]).toEqual([false,3,false])
 for(let i=0;i<overlaps;i++){
  expect(reads('n')).toBe(3+i)
  at.server.close('n')
  await at.list.refresh()
  expect(at.names()).not.toContain('n')
  reopenDM('n')
  const releaseCurrent=releaseNext
  releaseNext=at.delayNextID()
  releaseCurrent()
  await at.wait(10)
  expect([done,reads('n'),at.names().includes('n')]).toEqual([true,4+i,false])
 }
 releaseNext();await first;await at.wait(120000)
 dump('C8b '+overlaps,'n')
 expect(at.names()).toContain('n')
 const before=at.asked.length;await at.wait(120000)
 expect([at.asked.length,before,reads('n')]).toEqual([3+2*overlaps,3+2*overlaps,3+overlaps])
})

// Mixed: one call naming two conversations (a file lookup asks for two) shares the confirmation already out for each.
// Same missing X,Y, first reads sent while an earlier whole is in flight.
// Browser links may request one id; folder lookup may request two.
for (const scenario of ['waiting','sent','failed'] as const) it('mixed '+scenario, async()=>{
  await standing()
  at.holding(true)
  const whole=at.list.refresh()
  at.server.add('x','dm');at.server.add('y','dm')
  const x=at.list.readNow(['x'])
  const y=at.list.readNow(['y'])
  at.held.shift()!();await whole
  at.held.shift()!();await at.wait(10) // X first replies, X confirmation held; Y first still held
  expect([reads('x'),reads('y')]).toEqual([2,1])
  const yAnswer=at.held.shift()!
  if(scenario==='waiting'){yAnswer();await at.wait(10)}
  let result='pending'
  const mixed=at.list.readNow(['x','y']).then(()=>{result='ok'},(e:Error)=>{result=e.message})
  await at.wait(10)
  if(scenario!=='waiting'){yAnswer();await at.wait(10)}
  expect([reads('x'),reads('y'),result,at.held.length]).toEqual([2,2,'pending',2])
  // X and Y both have known confirmations in flight here. Let X answer first.
  if(scenario==='failed') at.fail.ids.add('y') // only a NEW duplicate Y will fail
  at.held.shift()!();await x;await at.wait(10)
  const whileYheld=[reads('x'),reads('y'),result,at.held.length]
  at.fail.ids.clear();at.holding(false);await release();await y;await mixed
  const names=at.names().filter(n=>['x','y'].includes(n))
  console.log('mixed '+scenario, JSON.stringify({whileYheld,result,names,asked:at.asked}))
  expect([whileYheld,result,names]).toEqual([[2,2,'pending',1],'ok',['x','y']])
})
