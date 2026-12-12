// @vitest-environment jsdom
// Probes of the cold review of the first sign-in's reads (Q867), moved here as they were except where said below. The
// fixture is accountList.test.ts's (./account, with `viewer` for another sign-in). Their own console lines are kept.
// Changed: one duplicate `joins` helper and the imports nothing here uses dropped. Three assertions (6, 10, 13) checked a goal set before the ruling that
// a conversation a read must answer for (a lack to read back, or a row that cannot be ordered: @@@two-orders) is read
// by id at once while the first channels join, not held for the reconciling read (统筹 12-13): each now expects that one
// read by id between the two whole reads; the two whole reads are unchanged.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { server as sockets } from '../../../../support/realtimeServer'
import { asked, backend, goOffline, goOnline, push, resetBackend, startAccount, wait } from './account'

vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('./account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/readWriter')>(), writeRead: (await import('./account')).writeRead,
}))

const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { createMemoryLocalSyncDb, openLocalSyncDb } = await import('../../../../../apps/desktop/src/lib/localSyncDb')
const { link } = await import('../../../../../apps/desktop/src/lib/connection/link')

type Account = Awaited<ReturnType<typeof startAccount>>
let disk: Awaited<ReturnType<typeof openLocalSyncDb>>
let at: Account | null = null
const start = async (): Promise<Account> => { at = await startAccount(disk); return at }

beforeEach(() => {
  resetBackend()
  disk = createMemoryLocalSyncDb()
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  const { server } = backend
  server.add('dm1', 'dm'); server.add('g1', 'group'); server.add('g1/a', 'topic', 'g1'); server.add('g2', 'group')
})
afterEach(async () => { await at?.stop(); at = null; await wait(2_000); vi.useRealTimers() })

const joins = () => sockets.sockets.at(-1)!.frames.filter(frame => frame.event === 'phx_join').map(frame => frame.topic).sort()
describe('Q867 live user topic, loss of replies to later joins only',()=>{
 const lists = () => asked.filter(({name}) => name === 'my_list').map(({ids}) => ids)
 const snapshot = (label:string) => console.log('Q867',label,JSON.stringify({asks:lists().map(ids=>ids?ids.length>5?ids.length:ids:'W'),rows:at?.names().length,newRow:at?.names().includes('new'),live:sockets.sockets.filter(s=>s.readyState===1).length,joins:joins().length,heartbeats:sockets.sockets.at(-1)!.frames.filter(f=>f.event==='heartbeat').length,link:link.state()}))
 it.each(['manual','reconnect','answers-back','small','normal'])('deferred group joins / %s', async how=>{
  if(how!=='small') for(let i=0;i<160;i++) backend.server.add('many'+i,'group')
  backend.held=[]
  const c=await start()
  await wait(250);snapshot(how+' user already standing');sockets.mute=how!=='normal'
  const held=backend.held;backend.held=null;held.forEach(release=>release());await wait(1)
  backend.server.add('new','dm',null,false);push(backend.server.join('new',true))
  await wait(999);snapshot(how+' 1s')
  await wait(14000);snapshot(how+' 15s')
  await wait(165000);snapshot(how+' 180s')
  const during=c.names().includes('new')
  if(how==='manual') {await c.account.refresh();snapshot(how+' refreshed')}
  if(how==='reconnect') {goOffline();await wait(4000);goOnline()}
  sockets.mute=false
  await wait(60000);snapshot(how+' recovered')
  expect(c.names()).toContain('new')
  expect(during).toBe(true)
 })
})
describe('Q867 first sign-in / account boundary via production account list + channels', () => {
 const lists = () => asked.filter(({name}) => name === 'my_list').map(({ids}) => ids)
 const release = () => { const held = backend.held!; backend.held = null; held.splice(0).forEach(run => run()) }
 const many = (n:number) => { for (let i=0;i<n;i++) backend.server.add('many'+i,'group') }
 const measure = (label:string) => console.log('Q867',label,JSON.stringify({asks:lists(),rows:at?.names().length,live:sockets.sockets.filter(s=>s.readyState===1).length,joins:joins().length}))
 const askForNew = () => { backend.server.add('new','dm',null,false); push(backend.server.join('new',true)) }
 it('1 first empty remains idle at two; two concurrent manual refreshes are coalesced',async()=>{
   backend.server.chats.clear(); backend.held=[]
   const c=await start(); await wait(200)
   const refresh1=c.account.refresh(),refresh2=c.account.refresh()
   release();await wait(120000);await Promise.all([refresh1,refresh2]);measure('1')
   expect(lists()).toEqual([null,null]);expect(c.names()).toEqual([])
 })
 it('2 first sign-in mid-read offline and rejoin while held; catch lost messages',async()=>{
   backend.held=[]; many(40); const c=await start(); await wait(250)
   goOffline();backend.server.message('g1','ann',true);await wait(1000)
   goOnline();await wait(7000);measure('2 before')
   release();await wait(60000);measure('2 after')
   expect(c.row('g1')?.calls).toBe(1);expect(lists()).toEqual([null,null])
 })
 it('3 explicit rows while the first group joins wait: direct read not gated',async()=>{
   backend.held=[]; const c=await start();await wait(250);sockets.mute=true;release();await wait(100)
   backend.server.add('extra','dm')
   expect((await c.account.rows(['extra'])).map(r=>r.id)).toEqual(['extra'])
   measure('3');sockets.mute=false;await wait(40000)
 })
 it('4 manual refresh on an already settled, initially empty list discovers only a DM, no extra reconcile',async()=>{
   backend.server.chats.clear();const c=await start();await wait(2000);expect(lists()).toEqual([null,null])
   backend.server.add('just-dm','dm');await c.account.refresh();await wait(60000);measure('4')
   expect(c.names()).toEqual(['just-dm']);expect(lists()).toEqual([null,null,null])
 })
 it('5 failed first read before personal channel stands, retry after it stands brings a DM: no third whole',async()=>{
   backend.server.chats.clear();backend.server.add('only','dm');backend.held=[]
   const c=await start();await wait(1);backend.heldFail=true;release();await wait(10);backend.heldFail=false
   await wait(60000);measure('5');expect(c.names()).toEqual(['only']);expect(lists()).toEqual([null,null])
 })
 it('6 full joined push before first answer still caps 40+ groups at two whole queries, none of the first groups read one by one',async()=>{
   many(40);backend.held=[];const c=await start();await wait(250)
   push(backend.server.add('instant','dm'));await wait(100);measure('6 before')
   release();await wait(60000);measure('6 after')
   expect(c.names()).toContain('instant');expect(c.names()).toContain('many39')
   expect(lists()).toEqual([null,['instant'],null]) // was [null,null]: the first answer lacks `instant`, listed since: read by id once
 })
 it('7 explicit refresh before joins, then one reconciliation after joins and targeted catch-up when unanswered channels actually stand',async()=>{
   backend.held=[]; const c=await start();await wait(250);sockets.mute=true;release();await wait(100)
   await c.account.refresh();sockets.mute=false;await wait(60000);measure('7')
   expect(lists()).toEqual([null,null,null,['g1','g1/a','g2']])
 })
 it('8 post-failure retry brings group joins, unrelated DM joined without row must not starve while WS joins have no replies',async()=>{
   many(160);backend.held=[];const c=await start();await wait(1)
   backend.heldFail=true;release();await wait(250);backend.heldFail=false;sockets.mute=true
   await wait(2500);expect(c.names()).toContain('many159');askForNew();await wait(180000);measure('8 before')
   const before=c.names().includes('new')
   sockets.mute=false;await wait(60000);measure('8 recovered');expect(c.names()).toContain('new')
   expect(before).toBe(true)
 })
 it('9 new session sees none of old delayed response after previous stop',async()=>{
   backend.held=[];const c=await start();await wait(300)
   const late=backend.held.splice(0);backend.held=null;await c.stop()
   publishRendererSession('SIGNED_OUT',null)
   publishRendererSession('SIGNED_IN',{access_token:'fake2',user:{id:'next'},expires_at:Math.floor(Date.now()/1000)+360000} as never)
   asked.length=0;backend.server.chats.clear();backend.server.add('fresh','dm')
   at=await startAccount(createMemoryLocalSyncDb(),{viewer:'next'})
   await wait(1000);late.forEach(run=>run());await wait(60000);measure('9')
   expect(at.names()).toEqual(['fresh']);expect(lists()).toEqual([null,null]);expect(joins()).toContain('user:next')
 })
 it('10 partial push during first wave eventually reconciles once',async()=>{
   backend.held=[];const c=await start();await wait(300);release();await wait(1)
   askForNew();await wait(60000);measure('10')
   expect(c.names()).toContain('new');expect(lists()).toEqual([null,['new'],null]) // was [null,null]: joined without its row, read at once
 })

 it('11 manual refresh with live user channel while other joins stall does not starve DM',async()=>{
   many(160);backend.held=[];const c=await start();await wait(250)
   sockets.mute=true;release();await wait(100)
   await c.account.refresh();askForNew();await wait(180000);measure('11 before')
   const before=c.names().includes('new')
   sockets.mute=false;await wait(60000);measure('11 recovered');expect(c.names()).toContain('new')
   expect(before).toBe(true)
 })
 it('12 empty initial response and one missed DM between send and user channel standing: no third whole',async()=>{
   backend.server.chats.clear();backend.held=[];const c=await start();await wait(1)
   backend.server.add('missed','dm');await wait(250);release();await wait(60000);measure('12')
   expect(c.names()).toContain('missed');expect(lists()).toEqual([null,null])
 })
 it('13 two groups never reply to joins still times out, rest of list recovered',async()=>{
   backend.held=[];const c=await start();await wait(250);sockets.mute=true;release();await wait(100)
   askForNew();await wait(60000);measure('13')
   expect(c.names()).toContain('new');expect(lists()).toEqual([null,['new'],null]) // was [null,null]: joined without its row, read at once
 })
})

// Q948: one of the first whole read's groups let go (left, removed, dissolved) before its channel first answered. Its
// answer will never come; the reconciling read must not wait for it, and the ordinary reads after it must go on.
describe('Q948 a first group let go before it answered', () => {
  const lists = () => asked.filter(({ name }) => name === 'my_list').map(({ ids }) => ids)
  const release = () => { const held = backend.held!; backend.held = null; held.splice(0).forEach(run => run()) }
  const firstRead = async () => {
    backend.held = []
    const c = await start()
    await wait(250)
    backend.server.message('g2', 'ann', true) // after the first answer's moment, before g2's channel: the reconciling read's
    return c
  }
  it.each([
    ['left', () => backend.server.leave('g1', 'left')],
    ['removed', () => backend.server.leave('g1', 'removed')],
    ['dissolved', () => backend.server.archive('g1')],
  ] as const)('%s: the list once more, and the call in g2 counted', async (_how, letGo) => {
    const c = await firstRead()
    release()
    await wait(5) // the joins are out, not answered
    push(letGo())
    await wait(180_000)
    expect(lists()).toEqual([null, null])
    expect(c.row('g2')).toMatchObject({ calls: 1 })
  })
  it('the last one waited for is let go: the list once more', async () => {
    const c = await firstRead()
    sockets.mute = true
    release()
    await wait(5)
    sockets.sockets.at(-1)!.fail('chat:g2:head') // g2 answers (it fell); g1 alone is waited for
    await wait(5)
    push(backend.server.leave('g1', 'left'))
    await wait(1_000)
    expect(lists()).toEqual([null, null])
    expect(c.row('g2')).toMatchObject({ calls: 1 })
    sockets.mute = false
  })
  it('let go and joined again at once: nothing is waited for forever, both counted', async () => {
    const c = await firstRead()
    release()
    await wait(5)
    push(backend.server.leave('g1', 'left'))
    push(backend.server.join('g1', true))
    await wait(180_000)
    expect(lists().filter(ids => ids === null).length).toBeGreaterThanOrEqual(2)
    expect(c.names()).toContain('g1')
    expect(c.row('g2')).toMatchObject({ calls: 1 })
  })
})
