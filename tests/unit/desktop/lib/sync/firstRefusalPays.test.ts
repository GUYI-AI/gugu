// @vitest-environment node
// The cold review Q1016's probe (a group's channel refused for the first time after its first answer: the read by id it
// owes had nothing to start it), moved here with its assertions turned to the fixed behaviour where marked.
import { RealtimeClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createChannels } from '../../../../../apps/desktop/src/lib/connection/channels'
import { createClock, readsMayChange } from '../../../../../apps/desktop/src/lib/connection/clock'
import { createLink } from '../../../../../apps/desktop/src/lib/connection/link'
import { createCellTable } from '../../../../../apps/desktop/src/lib/sync/cells'
import { createListRead } from '../../../../../apps/desktop/src/lib/sync/listRead'
import { FakeSocket, probe, resetServer, server } from '../../../../support/realtimeServer'
import { createServer, ME } from './server'
beforeEach(() => { resetServer(); vi.setSystemTime(1_700_000_000_000) })
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
const now = () => Date.now()-1_700_000_000_000
const at = (ms:number) => vi.advanceTimersByTimeAsync(ms-now())
type Case = 'plain'|'cohort'|'whole'|'busy'|'push'|'drain'
function make(which:Case) {
  const story:unknown[][]=[], note=(...s:unknown[]) => story.push([now(),...s])
  const calls:(string[]|null)[]=[], dates:number[]=[], each:Record<string,number>={}
  const busy = which==='busy'||which==='push'||which==='drain'
  const link=createLink({online:true,expired:()=>false,onCredential:()=>{}})
  const clock=createClock(()=>link.state()==='up'&&!link.writing(),undefined,readsMayChange(link))
  link.onReadAgain(clock.wake)
  const table=createCellTable(ME,()=>{})
  const net=createServer()
  const until=[0,53840,which==='whole'?84239:64000]
  // Only the server is scheduled. No stubs of subscription outcomes, table, payment, retries or app clock.
  const ends: Record<string,number[]>={ A:[64218,74227,84231,94530], B:which==='cohort'?[59216,60236,62256,77100]:[59216], C:[63835,74300,84239] }
  class Peer extends FakeSocket {
    send(data:string) {
      const [,,topic,event]=JSON.parse(data)
      const group=topic.match(/^realtime:chat:(.+):head$/)?.[1]
      if(event!=='phx_join'||!group) return super.send(data)
      const n=each[group]=(each[group]??0)+1
      const t=ends[group]?.[n-1], save=server.latency
      if(group==='A'||group==='B'||group==='C') note('join',group,n)
      if(busy && group.startsWith('R') && n>1 && !(which==='drain' && now()>=420000)) server.latency=9100
      else if(t && t>now() && (!busy || n===1)) server.latency=t-now()
      try { return super.send(data) } finally {server.latency=save}
    }
    say(...args:Parameters<FakeSocket['say']>) {
      if(args[2]==='realtime:chat:A:head' && args[3]==='phx_reply') note('wire-A',(args[4] as { status?: string }).status)
      return super.say(...args)
    }
  }
  const rt=new RealtimeClient('wss://backend.test/realtime/v1',{params:{apikey:'anon'},transport: Peer as never,reconnectAfterMs:()=>2**31-1})
  const channels=createChannels({realtime:rt,link,joinClock:clock,socketClock:createClock(()=>true,[1000,2000,5000,10000]),token:()=>'fixture',expired:()=>false,probe})
  channels.credentialChanged()
  const h=(id:string)=>'chat:'+id+':head'
  const groups=['A','B']
  if(which==='cohort') groups.push('C')
  if(busy) for(let i=0;i<160;i++) groups.push('R'+i)
  for(const g of groups) server.refused.add(h(g))
  while(groups.length<2000) groups.push('ok'+groups.length)
  for(const g of groups) net.add(g,'group')
  const owed=()=>table.unsettled(['A','B','C'])
  const check=(name:string)=>{note(name,'owed',owed(),'settled',channels.settled(),'writing',link.writing(),'link',link.state(),'reads',calls.slice())}
  const counts={A:0,B:0,R:0,settle:0}
  const list=createListRead({viewerId:ME,table,link,clock:{...clock,when(k,f){ if(k==='list:owed') note('pay',owed());clock.when(k,f)}},
    connection:{...channels,listen(topic,event,took,state){return channels.listen(topic,event,took,(s,e)=>{
      state?.(s,e)
      if(s==='refused') {if(topic===h('A'))counts.A++;if(topic===h('B'))counts.B++;if(topic.startsWith('chat:R'))counts.R++}
      if([h('A'),h('B'),h('C')].includes(topic))note('state',topic,s,owed(),channels.settled())
    })},onSettled(cb){return channels.onSettled(wave=>{counts.settle++;note('settled',wave.length,owed());cb(wave)})}},
    server:{async myList(ids){
      calls.push(ids?[...ids]:null); dates.push(now()); const n=calls.length
      const ans=structuredClone(net.myList(ids))
      note('ask',ids??'W')
      if(until[n]>now()) await new Promise<void>(resolve=>setTimeout(resolve,until[n]-now()))
      note('reply',ids??'W');return ans
    },isMember:async id=>net.isMember(id),topicsOf:async id=>net.topics(id)},
    people:async()=>{},heard:async()=>{},unnamed:()=>{},whole:s=>note('whole',s),told:()=>{},announce:()=>{},behind:()=>{},decided:()=>{}})
  list.start()
  const complete=()=>{const socket=server.sockets.at(-1)!; note('end',{counts,beats:socket.frames.filter(x=>x.event==='heartbeat').length,live:socket.readyState,ids:Object.keys(each).length});console.log('Q1016',which,JSON.stringify(story));list.stop()}
  return {check,calls,dates,counts,table,net,channels,owed,complete,story}
}
it.each(['plain','cohort','whole'] as const)('%s: first timeout then once refused A; immediately refused B',async which=>{
  const c=make(which)
  try {
    await at(64220);c.check('late-refusal-on-wire')
    await at(72000);c.net.message('A','someone',true)
    await at(74228);c.check('A1')
    await at(84232);c.check('A2')
    await at(84241);c.check('after-A2')
    await at(101000);c.check('A3')
    expect(c.calls).toEqual([null,null,['A']])
    // Was 84239 for cohort: a first refusal now pays at the next tick (74228); plain's settling pays in the same one.
    expect(c.dates).toEqual([0,63840,which==='whole'?84239:which==='plain'?74227:74228])
    expect(c.table.get('A')?.base?.calls).toBe(1)
    expect(c.counts.A).toBe(3);expect(c.counts.B).toBe(5)
    expect(c.owed()).toEqual([])
  }finally{c.complete()}
})
it.each(['busy','push','drain'] as const)('%s: unresolved A with 160 continuously overlapping secondary retries on an otherwise live connection',async which=>{
  const c=make(which)
  try{
    await at(65000);c.check('after-W2');c.net.message('A','someone',true)
    await at(420000);c.check('quiet')
    const before=c.table.get('A')?.base?.calls
    expect(c.counts.A).toBeGreaterThan(2)
    expect(c.counts.R).toBeGreaterThan(1000)
    expect(server.sockets).toHaveLength(1)
    expect(server.sockets[0].readyState).toBe(1)
    expect(server.sockets[0].frames.filter(x=>x.event==='heartbeat').length).toBeGreaterThan(10)
    // Was: owed until an unrelated push (push) or the whole wave drained (drain). A first refusal now pays at once.
    expect({reads:c.calls,calls:before,unsettled:c.owed()}).toEqual({reads:[null,null,['A']],calls:1,unsettled:[]})
  }finally{c.complete()}
})
