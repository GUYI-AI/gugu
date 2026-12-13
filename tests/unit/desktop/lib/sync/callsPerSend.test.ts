// Calls per send (cold reviews Q1231, Q1237): files sent at once count once, as `my_list` counts them, and a push never
// reads the list. Its matrix, moved here as it was except where said. Where a file arrives after a whole read that named
// only its latest call, the row cannot tell whether an earlier file of the same send was counted there (a whisper, a
// direct message, an older send before another call): it counts it, over the server, until the next whole read
// (`over`, per conversation; it adds up over several such sends).
import {it,expect} from 'vitest'
import {createCellTable} from '../../../../../apps/desktop/src/lib/sync/cells'
import {lineOf} from '../../../../../apps/desktop/src/lib/sync/conversation'
import {readMyList} from '../../../../../apps/desktop/src/lib/sync/listAnswers'
import {readUserEvent,readHeadEvent} from '../../../../../apps/desktop/src/lib/sync/listEvents'
import {rowOf} from '../../../../../apps/desktop/src/lib/sync/listView'
import {chatLineCalls} from '../../../../../apps/desktop/src/lib/messages/chatLineUnread'
const me='viewer', at='2026-12-01T00:00:00Z', A='f59f8029-5d28-464a-b7ca-e0382b953ffa', B='eb28a2a1-d17d-40b2-a41e-f90f58ffeb07', C='0c2e4b6a-9d3f-4e71-8a52-3b6f1d7c9e04'
type Kind='personal'|'whisper'|'peer'|'everyone'|'other'|'self'
const m=(seq:number,sg:string|null=A,kind:Kind='personal',id='room')=>({seq,sg,kind,id})
type M=ReturnType<typeof m>
const pos=(v:M)=>({message_id:v.id+'-'+v.seq,seq:v.seq})
const preview=(v:M)=>({id:pos(v).message_id,seq:v.seq,created_at:at,content_type:'attachment',sender_user_id:v.kind==='self'?me:'ann',preview:'file',...(v.sg?{send_group_id:v.sg,send_group_size:6}:{})})
// Minimal projection of list_details_of and list_lines (the inlined preview and separate call differ).
function raw(id:string,all:M[],read=0,head=0) {
 const own=all.filter(v=>v.id===id),latest=own.at(-1)?.seq??0
 const unseen=own.filter(v=>v.seq>read&&v.kind!=='self')
 const calls=unseen.filter(v=>v.kind!=='other')
 const explicit=calls.filter(v=>v.kind!=='peer'),last=explicit.at(-1)
 const visible=own.filter(v=>v.kind!=='whisper').at(-1)
 const n=(forAll:boolean)=>new Set(calls.filter(v=>(v.kind==='everyone')===forAll).map(v=>v.sg??pos(v).message_id)).size
 const first=explicit[0]?.kind==='everyone'&&explicit[0].sg?own.find(v=>v.sg===explicit[0].sg):explicit[0]
 const separate=last&&{message_id:pos(last).message_id,seq:last.seq,created_at:at,content_type:'attachment',sender_user_id:'ann',preview:'file',...(last.sg?{send_group_size:6}:{})}
 return {id,kind:id==='dm'?'dm':id==='room'?'group':'topic',status:'active',created_at:at,source_chat_id:id.startsWith('topic')?'room':null,peer_user_id:id==='dm'?'ann':null,
 list_v:'2',version:2,notification_level:'all',settings_version:0,native_personal_activity_revision:'0',latest_seq:latest,head_seq:head,last_read_seq:read,
 calls:n(true)+n(false),first_unread:unseen.length?pos(unseen[0]):null,first_call:first&&pos(first),
 ...(visible?{preview:preview(visible)}:{}),...(last&&visible===last?{latest_call_is_preview:true}:last?{latest_call:separate}:{})}
}
const [one,two,three,four,five,six]=[1,2,3,4,5,6].map(i=>m(i)),batch=[one,two,three,four,five,six]
function check(name:string,base:M[],tail:M[],read=0,here=0,over:Record<string,number>={}){
 it(name,()=>{
 const all=[...new Map([...base,...tail].map(v=>[v.id+'-'+v.seq,v])).values()].sort((a,b)=>a.seq-b.seq)
 const ids=[...new Set(['room',...all.map(v=>v.id)])]
 const group=(v:M)=>v.id!=='dm'&&v.kind!=='whisper'
 const seq=(v:M)=>all.filter(group).indexOf(v)+1
 const start=base.filter(group).length
 const table=createCellTable(me)
 table.write([{kind:'stood',channel:'user:viewer'},{kind:'stood',channel:'chat:room:head'}])
 const begin=ids.map(id=>raw(id,base,read,start))
 const readRows=(rows:unknown[])=>table.write([{kind:'read',asked:null,sent:table.send(),rows:readMyList({complete:true,people:[],personal_state_observed_revision:'0',rows}).rows}])
 readRows(begin)
 for(const v of tail) {
 const p=preview(v)
 const packet=group(v)?readHeadEvent('room','head',{chat_id:'room',topic_id:v.id==='room'?null:v.id,seq:v.seq,message_id:p.id,sender_user_id:p.sender_user_id,head_seq:seq(v),preview:p,calls:v.kind==='other'?[]:[v.kind==='everyone'?'*':me]},me):readUserEvent('call',{chat_id:v.id,row:{...p,is_whisper:v.kind==='whisper'},preview:p,reason:v.kind==='peer'?'peer':'named'},me)
 table.write(packet.changes)
 }
 if(here)table.write([{kind:'read-here',id:'room',seq:here}])
 const actual=ids.map(id=>rowOf(table.get(id)!,()=>null,new Map())!)
 const full=ids.map(id=>raw(id,all,Math.max(here,read),all.filter(group).length))
 const expected=full.map(r=>r.calls)
 const lines=Object.fromEntries(chatLineCalls(actual))
 // Counting calls never makes a row inexact, so it never owes a read by id (05 and 11 owe one for the fixture's
 // head-number gaps and unlisted topics, as on dev).
 ids.forEach(id=>expect(lineOf(table.get(id)!).exact,id).toBe(true))
 readRows(full)
 const settled=ids.map(id=>lineOf(table.get(id)!).calls)
 const bucket=actual.map(v=>v.calls)
 expect(settled).toEqual(expected)
 // The server's count, but for a late file of a send the whole read may have counted: one more, until the next whole read.
 expect(bucket).toEqual(ids.map((id,i)=>expected[i]!+(over[id]??0)))
 expect(lines.room).toBe(ids.reduce((sum,id,i)=>sum+(id!=='dm'?expected[i]!+(over[id]??0):0),0))
 })
}
check('01 one push send',[],batch)
for(let i=1;i<=5;i++)check('02 split at '+i,batch.slice(0,i),batch.slice(i))
check('03 earlier send', [m(1,B)],batch.slice(1))
check('04 distinct ungrouped',[],[m(1,null),m(2,null)])
check('05 out of order + replay',[],[three,one,four,two,one,six,five])
check('06 all whisper',[],batch.map(x=>m(x.seq,A,'whisper')))
check('07 split whisper',batch.slice(0,3).map(x=>m(x.seq,A,'whisper')),batch.slice(3).map(x=>m(x.seq,A,'whisper')),0,0,{room:1})
check('08 split ordinary DM',batch.slice(0,3).map(x=>m(x.seq,A,'peer','dm')),batch.slice(3).map(x=>m(x.seq,A,'peer','dm')),0,0,{dm:1})
check('09 public preview no longer call',[one,two,m(3,null,'other')],[four,five,six],0,0,{room:1})
check('10 separate calls interleaved',[one,two,m(3,B)],[four,five,six],0,0,{room:1})
check('11 topic rollup',[one],[two,m(1,B,'personal','topicA'),m(2,B,'personal','topicA'),m(1,null,'personal','topicB')])
check('12 read 3 push only',[],batch,0,3)
check('13 read all',[],batch,0,6)
check('14 read 3 split',batch.slice(0,3),batch.slice(3),0,3)
check('15 read 3 base',batch,[],3)
check('16 everyone read 3',[],batch.map(v=>m(v.seq,A,'everyone')),0,3)
// 17: one named file and one @everyone file in the same send are one call here, two for the server (it counts personal
// and everyone calls apart). A send uses one addressing mode; kept as a known error.
check('17 mixed addressing',[one],[m(2,A,'everyone')],0,0,{room:-1})
check('18 self and non-call',[],[m(1,A,'self'),m(2,B,'other'),three,four])
check('19 control: prior call in same chat',[m(1,B),m(2,null,'other')],[three,four])
check('20 everyone only',[],batch.map(v=>m(v.seq,A,'everyone')))
check('21 split after public preview changed', [one,two,m(3,null,'other')],[four],0,0,{room:1})
check('22 split DM one later', [m(1,A,'peer','dm')],[m(2,A,'peer','dm')],0,0,{dm:1})
check('23 split whisper one later',[m(1,A,'whisper')],[m(2,A,'whisper')],0,0,{room:1})
check('24 split whisper different group',[m(1,B,'whisper')],[m(2,A,'whisper')])
check('25 split DM different group',[m(1,B,'peer','dm')],[m(2,A,'peer','dm')])
check('26 independent topic same identifier',[one],[m(1,A,'personal','topicA')])
check('27 all peer DM',[],batch.map(v=>m(v.seq,A,'peer','dm')))
check('28 everyone split',batch.slice(0,3).map(v=>m(v.seq,A,'everyone')),batch.slice(3).map(v=>m(v.seq,A,'everyone')))
check('29 local read across intact base',batch,[],0,3)
// Known errors kept as they are (cold review Q1247), so they do not grow: the base names one latest call, so of three
// sends split across a whole read only the one it names is known (public 5 / 3; whispers and direct messages, which name
// none, 6 / 3; dev showed 15 / 3); and a tail longer than it keeps folds into the base, losing an older send's identity.
const split3=(kind:Kind,id='room')=>{
 const groups=[A,B,C], base:M[]=[], tail:M[]=[]
 groups.forEach((g,i)=>{ base.push(m(2*i+1,g,kind,id),m(2*i+2,g,kind,id)) })
 groups.forEach((g,i)=>{ for(let k=0;k<4;k++) tail.push(m(7+4*i+k,g,kind,id)) })
 return {base,tail}
}
check('31 three sends split across a whole read, public',split3('personal').base,split3('personal').tail,0,0,{room:2})
check('31 three sends split across a whole read, whisper',split3('whisper').base,split3('whisper').tail,0,0,{room:3})
check('31 three sends split across a whole read, direct',split3('peer','dm').base,split3('peer','dm').tail,0,0,{dm:3})
{
 const singles=(from:number,n:number)=>Array.from({length:n},(_,i)=>m(from+i,null))
 const files=(from:number,n:number)=>Array.from({length:n},(_,i)=>m(from+i,A))
 check('32 a fold loses an older send\'s identity',[m(1,null)],[...singles(2,29),...files(31,2),...singles(33,35),...files(68,4)],0,0,{room:1})
}

it('30 indistinguishable whisper split requires more information',()=>{
 const a=raw('room',[m(1,A,'whisper')])
 const b=raw('room',[m(1,B,'whisper')])
 expect(a).toEqual(b)
 const last=m(2,A,'whisper')
 expect(raw('room',[m(1,A,'whisper'),last]).calls).toBe(1)
 expect(raw('room',[m(1,B,'whisper'),last]).calls).toBe(2)
})
