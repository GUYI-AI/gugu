// @vitest-environment jsdom
// Probes of the cold review Q948 (a first group let go before its channel answered), moved here as they were; the fixture is
// accountList.test.ts's (./account) instead of the review's copy of it, and the imports nothing here uses dropped. Their
// own console lines are kept.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { server as sockets } from '../../../../support/realtimeServer'
import { asked, backend, push, resetBackend, startAccount, wait } from './account'

vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('./account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/readWriter')>(), writeRead: (await import('./account')).writeRead,
}))

const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { createMemoryLocalSyncDb, openLocalSyncDb } = await import('../../../../../apps/desktop/src/lib/localSyncDb')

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
describe('Q867 first sign-in / account boundary via production account list + channels', () => {
 const lists = () => asked.filter(({name}) => name === 'my_list').map(({ids}) => ids)
 const release = () => { const held = backend.held!; backend.held = null; held.splice(0).forEach(run => run()) }
 const many = (n:number) => { for (let i=0;i<n;i++) backend.server.add('many'+i,'group') }
 const measure = (label:string) => console.log('Q867',label,JSON.stringify({asks:lists(),rows:at?.names().length,live:sockets.sockets.filter(s=>s.readyState===1).length,joins:joins().length}))
 it.each(['left','removed','archived'] as const)('Q948 paired: g1 %s while joining; g2 present and caught up',async why=>{
   backend.held=[];const c=await start();await wait(300)
   expect(sockets.sockets.at(-1)!.joined('chat:g2:head')).toBe(false)
   push(backend.server.message('g2','friend',true))
   release();await wait(1)
   expect(joins()).toContain('chat:g1:head')
   expect(sockets.latency).toBeGreaterThan(1) // joined() is a send check, not an ACK; sent with 20ms latency
   push(why==='archived'?backend.server.archive('g1'):backend.server.leave('g1',why))
   await wait(180000)
   measure('paired '+why);console.log('Q948 paired',why, c.row('g2')?.calls)
   expect(c.row('g2')?.calls).toBe(1)
 })
 it('Q948 once refreshed after cancel, still catch a subsequent channel gap',async()=>{
   backend.held=[];const c=await start();await wait(300)
   release();await wait(1);push(backend.server.leave('g1','removed'))
   await wait(1000);await c.account.refresh();await wait(500)
   push(backend.server.message('g2','friend',false));await wait(100)
   backend.server.message('g2','friend',true)
   push(backend.server.message('g2','friend',false));await wait(60000)
   measure('paired gap');console.log('Q948 gap',c.row('g2')?.calls)
   expect(c.row('g2')?.calls).toBe(1)
 })
 it('Q948 held second whole: no first-wave by id until the answer',async()=>{
   many(40);backend.held=[];await start();await wait(300)
   release();await wait(1);backend.held=[]
   await wait(150);expect(lists()).toEqual([null,null])
   await wait(1000);measure('paired before held reply');expect(lists()).toEqual([null,null])
   release();await wait(2000);measure('paired after held reply');expect(lists()).toEqual([null,null])
 })
 it('Q948 full group joined via push is standing before first snapshot returns',async()=>{
   many(40);backend.held=[];const c=await start();await wait(300)
   push(backend.server.add('g3','group'));await wait(300)
   expect(sockets.sockets.at(-1)!.joined('chat:g3:head')).toBe(true)
   measure('paired before seen group')
   push(backend.server.message('g3','friend',true))
   release();await wait(60000);measure('paired after seen group')
   expect(c.row('g3')?.calls).toBe(1);expect(c.names()).toContain('g3')
 })
})
