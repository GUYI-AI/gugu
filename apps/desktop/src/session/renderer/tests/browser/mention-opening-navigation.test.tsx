import { joinedChat } from './mentionOpeningConnection'
import { act, useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { messageSeen } from '@/components/chat/messageSeen'
import { requestUnreadMessageReveal, type CapturedUnreadEntry } from '@/lib/chatUnreadLocator'
import { chat, createReactHarness, message, renderWithAppProviders, unread } from '../../../../../../../tests/support/testHarness'
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

import { ChatStoreProvider, useChatStore } from '@/store/chatContext'
import { ChatHistoryWindow } from '@/store/chatHistoryWindow'
import { useChatUnreadStreamNavigation } from '@/lib/chatUnreadStreamNavigation'
import { announceLiveCalls, watchLiveCalls, liveCallsOf, whisperCallsOf } from '@/lib/messages/liveCalls'
import { startCallStops, withLiveCalls } from '@/lib/messages/callStopCursor'
import { readNextCalls } from '@/lib/messages/nextCalls'
import { openingCalls } from '@/lib/messages/openingCalls'
import type { Announced } from '@/lib/sync/listRead'
import type { NewMessage } from '@gugu/core/shared/chat-list/conversation'
import { attachChatLine } from '@/lib/chatLineChannel'
import { conversationOpened, heldConversationEv, readConversationEvent } from '@/lib/conversationChannel'
vi.mock('@/lib/messages/nextCalls', () => ({ NEXT_CALLS_BATCH: 20, readNextCalls: vi.fn() }))

const who = 'user-1'
const call = {message_id: 'm7', seq: 7}
const listed = (calls: number) => chat({id:'group',kind:'group',name:'Group',next_message_seq:calls===1?21:41,first_call:call,first_unread:call,calls,last_read_seq:call.seq-1})
const rows = (second:number) => Array.from({length:40}, (_,i) => message({id:'m'+(i+1),seq:i+1, chat_id:'group', sender_user_id:'sender',
  created_at:'2026-11-19T08:00:00Z',content:'Message '+(i+1)+'. '+('A long line in a busy group. '.repeat(i%4+1)),to_user_ids: [7,second].includes(i+1)?[who]:[]}))
let harness: ReturnType<typeof createReactHarness>
const viewport = () => harness.container.querySelector<HTMLElement>('[data-unread-stream-surface="main"]')!
const pill = () => harness.container.querySelector<HTMLElement>('[data-unread-mention]')
const rect = (n:number) => viewport().querySelector<HTMLElement>('[data-msg-id="m'+n+'"]')?.getBoundingClientRect()
const sees = (n:number) => !!rect(n) && rect(n)!.bottom>viewport().getBoundingClientRect().top && rect(n)!.top<viewport().getBoundingClientRect().bottom
const settled = () => untilStable('stable scroll and label',()=>[viewport().scrollTop,viewport().scrollHeight,pill()?.textContent,pill()?.hasAttribute('aria-busy')])
const clickTo = async (n:number) => {
  await page.getByRole('button',{name:/mention(s)? of you/}).click()
  await until('confirmed at m'+n,()=>sees(n)&&!pill()?.hasAttribute('aria-busy'))
  await settled()
}
const cleanups: (()=>void)[] = []
afterEach(()=>{for(const cleanup of cleanups.splice(0))cleanup();harness.cleanup();vi.mocked(readNextCalls).mockReset()})
// The server's calls when asked (readNextCalls pages them), and a promise the answer waits for (a slow server).
type Server = { calls?: number[]; answer?: Promise<void> }
async function open(width:number, count:number, second:number, race=false, server:Server={}) {
  await page.viewport(width,700)
  harness=createReactHarness()
  let nav: ReturnType<typeof useChatUnreadStreamNavigation>
  const chatsRef={current:[listed(count)]}
  const deps={saw:vi.fn(),user:{id:who}, chatsRef, activeChatIdRef:{current:'group'},isChatOpen:()=>true,getMessageSnapshotEpoch:()=>1,setActiveChatId:vi.fn(),loadChats:vi.fn(),cancelChatOpenRef:{current:vi.fn()}}
  function Navigation({visible}:{visible:boolean}){nav=useChatUnreadStreamNavigation(deps);return visible?<Content/>:null}
  // This fixture ends off the tail. Keep its saved position out of other tests' default group viewport.
  function Content(){
    const base=useChatStore()
    return <ChatStoreProvider value={{...base,unreadEntry:nav.entryFor('group'),unreadOpening:nav.openingFor('group')}}><div style={{height:600,display:'flex',flexDirection:'column'}}><ChatAreaPanel viewportKey="mention-opening" mobile={width===375}/></div></ChatStoreProvider>
  }
  const list = rows(second)
  const show = async (entry?: CapturedUnreadEntry | null, messages = list) => renderWithAppProviders(harness,<Navigation visible={!!entry}/>,{chat:{chats:chatsRef.current,activeChat:chatsRef.current[0],activeChatId:'group', messages, unreadEntry:entry??null,unreadOpening:entry?{chatId:'group',generation:entry.generation,readThrough:entry.locator.message_seq-1}:null,jumpToUnreadEntry:vi.fn()}})
  await show()
  await act(async()=>nav.beginChatOpen('group'))
  const entry=nav!.entryFor('group')!
  expect(entry.calls).toBe(count)
  vi.mocked(readNextCalls).mockImplementation(async(_,after) => { const calls=server.calls??[7,second]; await server.answer; return calls.filter(n=>n>after) })
  if(race){
    // The open response already includes the queued event: only the server's calls of the opening hold it.
    const announced=vi.fn()
    cleanups.push(watchLiveCalls(announced))
    const events = new Map<string,(data:unknown)=>void>()
    const failed=vi.fn()
    const detach=attachChatLine({current:vi.fn(),userId:who,chatId:'group',readMemberReadSeqs:()=>({}),setMemberReadSeqs:vi.fn(),noteCommittedMessages:vi.fn(),failed,
      open:async()=>({ev:40,latestSeq:40,viewV:1,room:{roster:1,settings:1,tasks:1,announcements:1},reads:{}})},
      joinedChat(events))
    cleanups.push(detach)
    const raw={ev:second,row:{...list[second-1],ev:second,deliveries:[],delivery_blocks:[],deleted_at:null,is_whisper:false,thread_root_id:null}}
    const event=readConversationEvent('group','message',raw,who)
    if(event.kind!=='message')throw Error('unexpected event')
    expect(liveCallsOf([event.message],who)).toEqual([{chatId:'group',seq:second}])
    events.get('chat:group|message')!(raw)
    await conversationOpened(who,'group')
    expect(failed).not.toHaveBeenCalled()
    expect(heldConversationEv(who,'group')).toBe(40)
    expect(announced).not.toHaveBeenCalled()
    chatsRef.current=[listed(2)]
    nav!.finishChatOpen('group')
  }
  await show(entry)
  await until('pill and tail',()=>(!!server.answer||!!pill()) && !!rect(40))
  await settled()
  expect(nav!.entryFor('group')).toBe(entry)
  expect(sees(7)).toBe(false)
  return {entry,show,chatsRef,list,nav:()=>nav}
}
it.each([1100,375])('open snapshot overtakes the captured count at %i', async width=>{
  await open(width,1,21,true)
  expect(sees(21)).toBe(false)
  const before=pill()?.textContent
  await clickTo(7)
  expect(sees(21)).toBe(false)
  expect(pill()).not.toBeNull()
  await clickTo(21)
  expect(before).toContain('2 mentions')
  expect(readNextCalls).toHaveBeenCalledOnce()
  expect(pill()).toBeNull()
  expect(readNextCalls).toHaveBeenCalledWith('group',6)
})
it.each([1100,375])('reader scrolls between two sparse mentions at %i', async width=>{
  await open(width,2,32)
  await clickTo(7)
  await until('scroll to m18',()=>{if(sees(18)&&!sees(8))return true;viewport().scrollTop+=100;return false})
  await settled()
  expect(sees(32)).toBe(false)
  expect(rect(8)!.bottom).toBeLessThanOrEqual(viewport().getBoundingClientRect().top)
  const direction=pill()?.textContent, top=viewport().scrollTop
  const below=rect(32)?rect(32)!.top>=viewport().getBoundingClientRect().bottom:'unmounted'
  await clickTo(32)
  expect(below).not.toBe(false)
  expect(readNextCalls).toHaveBeenCalledOnce()
  expect(pill()).toBeNull()
  expect(viewport().scrollTop).toBeGreaterThan(top)
  expect(direction).toContain('↓')
})
it.each([1100,375])('off-tail live call during reveal with refreshed list at %i', async width=>{
  const {entry,show,chatsRef}=await open(width,1,0)
  const live = vi.fn()
  cleanups.push(watchLiveCalls(live))
  const handle = () => {
    if(!pill()?.hasAttribute('aria-busy') || !sees(7))return
    viewport().removeEventListener('scroll',handle)
    announceLiveCalls([{chatId:'group',seq:41}])
  }
  viewport().addEventListener('scroll',handle)
  await clickTo(7)
  expect(live).toHaveBeenCalledOnce()
  chatsRef.current=[{...listed(1),...unread(0),last_read_seq:40,next_message_seq:42}]
  await show(entry)
  await settled()
  expect(sees(7)).toBe(true)
  expect(pill()?.textContent).toContain('↓')
  expect(pill()?.textContent).toContain('1 mention')
})

// @@@row-placement: a mention landing at the bottom I am reading is read there, taken as any mention seen on screen.
// Reading it takes none of the opening's mentions away: the pill still reaches both (Dot's review of #5453).
it.each([1100,375])('a new mention read at the bottom leaves the opening\'s mentions at %i', async width=>{
  const {entry,show,list}=await open(width,2,21)
  expect(pill()?.textContent).toContain('2 mentions')
  announceLiveCalls([{chatId:'group',seq:41}])
  await show(entry,[...list,message({id:'m41',seq:41,chat_id:'group',sender_user_id:'sender',created_at:'2026-11-19T08:00:00Z',content:'Message 41.',to_user_ids:[who]})])
  await until('the new mention is read at the bottom',()=>{const row=rect(41),view=viewport().getBoundingClientRect();return !!row&&row.top>=view.top&&row.bottom<=view.bottom})
  await settled()
  expect(pill()?.textContent).toContain('↑')
  expect(pill()?.textContent).toContain('2 mentions')
  await clickTo(7)
  expect(pill()?.textContent).toContain('1 mention')
  await clickTo(21)
  expect(readNextCalls).toHaveBeenCalledOnce()
  expect(pill()).toBeNull()
})

// The opening's answer can be read again in the same opening (@@@opening-calls-refresh), with the panel up or away.
// A mention read as it landed at the bottom was seen: the server now lists it after the opening's read position, and
// it still does not come back. One that landed while the panel was away still shows, alone.
const m41 = () => message({id:'m41',seq:41,chat_id:'group',sender_user_id:'sender',created_at:'2026-11-19T08:00:00Z',content:'Message 41.',to_user_ids:[who]})
// Lines after it that push it out of view, as a busy group does.
const after41 = () => Array.from({length:20},(_,i)=>message({id:'m'+(42+i),seq:42+i,chat_id:'group',sender_user_id:'sender',created_at:'2026-11-19T08:00:00Z',content:'Line '+(42+i)+'. '+'A long line in a busy group. '.repeat(3),to_user_ids:[]}))
const readAgain = (entry:CapturedUnreadEntry) => act(async()=>{ await openingCalls.refresh('group', undefined, entry.generation) })
it.each([1100,375])('a mention read as it landed at the bottom stays seen when the answer is read again at %i', async width=>{
  const server:Server={calls:[7,21]}
  const {entry,show,list}=await open(width,2,21,false,server)
  announceLiveCalls([{chatId:'group',seq:41}])
  await show(entry,[...list,m41()])
  await until('the new mention is read at the bottom',()=>{const row=rect(41),view=viewport().getBoundingClientRect();return !!row&&row.top>=view.top&&row.bottom<=view.bottom})
  await settled()
  await show(entry,[...list,m41(),...after41()])
  await until('pushed out of view',()=>!!rect(61)&&!sees(41))
  await settled()
  await show()
  server.calls=[7,21,41]
  await readAgain(entry)
  await show(entry,[...list,m41(),...after41()])
  await until('the panel is back',()=>!!harness.container.querySelector('[data-unread-stream-surface="main"] [data-msg-id]'))
  await settled()
  expect(sees(41)).toBe(false)
  expect(readNextCalls).toHaveBeenCalledTimes(2)
  expect(pill()?.textContent).toContain('2 mentions')
})
// Away is not over: however long the panel is gone, the same opening does not ask again. Asked again, the server would
// name what came since and was never a stop here, and calls already seen would be counted again.
it.each([1100,375])('the panel back long after does not ask for the opening\'s calls again at %i', async width=>{
  const server:Server={calls:[7,21]}
  const {entry,show,list}=await open(width,2,21,false,server)
  await clickTo(7)
  await clickTo(21)
  expect(pill()).toBeNull()
  server.calls=[7,21,41]
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
  try {
    await show()
    await vi.advanceTimersByTimeAsync(60*60_000)
  } finally { vi.useRealTimers() }
  await show(entry,[...list,m41()])
  await until('the panel is back',()=>!!harness.container.querySelector('[data-unread-stream-surface="main"] [data-msg-id]'))
  await settled()
  expect(sees(41)).toBe(false)
  expect(readNextCalls).toHaveBeenCalledOnce()
  expect(pill()).toBeNull()
})
it.each([1100,375])('a mention that landed while the panel was away still shows when the answer is read again at %i', async width=>{
  const server:Server={calls:[7,21]}
  const {entry,show,list}=await open(width,2,21,false,server)
  await clickTo(7)
  await clickTo(21)
  expect(pill()).toBeNull()
  await show()
  announceLiveCalls([{chatId:'group',seq:41}])
  server.calls=[7,21,41]
  await readAgain(entry)
  await show(entry,[...list,m41()])
  await until('the panel is back',()=>!!harness.container.querySelector('[data-unread-stream-surface="main"] [data-msg-id]'))
  await settled()
  expect(sees(41)).toBe(false)
  expect(readNextCalls).toHaveBeenCalledTimes(2)
  expect(pill()?.textContent).toContain('1 mention')
  await clickTo(41)
  expect(pill()).toBeNull()
})

// The × ends the opening's mentions, not the opening: mentions landing after it, off screen, still bring the pill back,
// counting only them, and the panel mounted again in the same opening does not bring the dismissed ones back. Entering
// again is another opening (review of #5453).
it.each([1100,375])('mentions landing after the × still show the pill, without the dismissed ones, at %i', async width=>{
  const {entry,show,list,nav}=await open(width,2,21)
  expect(pill()?.textContent).toContain('2 mentions')
  await page.getByRole('button',{name:/dismiss/i}).click()
  await settled()
  expect(pill()).toBeNull()
  await show()
  expect(viewport()).toBeNull()
  await show(entry)
  await until('the panel is back',()=>!!rect(40))
  await settled()
  expect(pill()).toBeNull()
  await until('scrolled away from the bottom',()=>{viewport().scrollTop=0;return !sees(40)})
  await settled()
  const labels=new Set<string>()
  const watch=new MutationObserver(()=>labels.add(pill()?.textContent ?? ''))
  watch.observe(harness.container,{subtree:true,childList:true,characterData:true})
  cleanups.push(()=>watch.disconnect())
  const landed=[41,42].map(seq=>message({id:`m${seq}`,seq,chat_id:'group',sender_user_id:'sender',created_at:'2026-11-19T08:00:00Z',content:`Message ${seq}.`,to_user_ids:[who]}))
  announceLiveCalls([{chatId:'group',seq:41},{chatId:'group',seq:42}])
  await show(entry,[...list,...landed])
  await until('the pill is back',()=>!!pill())
  await settled()
  expect(pill()?.textContent).toContain('↓')
  expect(pill()?.textContent).toContain('2 mentions')
  expect([...labels].filter(label=>/[34] mentions/.test(label))).toEqual([])
  // m41 and m42 are neighbours: reaching m41 may show both.
  await clickTo(41)
  if(pill()) await clickTo(42)
  expect(pill()).toBeNull()
  expect(sees(7)).toBe(false)
  await show()
  await act(async()=>nav().beginChatOpen('group'))
  await show(nav().entryFor('group'))
  await until('the next opening counts its mentions',()=>!!pill()?.textContent?.includes('2 mentions'))
})

// @@@seen-inset: the composer floats over the end of the list. A mention behind it is inside the scroller and not on
// screen: it stays a stop until it shows above the composer (review of #5453: the pill ended with one mention never seen).
// At 375 the composer floats over the list here; this harness's desktop frame ends the list above it.
it.each([375])('a mention behind the composer is not seen at %i', async width=>{
  const held=Promise.withResolvers<void>()
  await open(width,2,21,false,{answer:held.promise})
  const cards=()=>harness.container.querySelector('[data-chat-bottom-dock]')!.lastElementChild!.getBoundingClientRect()
  // Lay out the earlier rows while the server's answer is held. Passing m21 while
  // preparing their geometry must not be part of the visibility observation.
  await until('the earlier rows have mounted',()=>{
    if(rect(1) && rect(21))return true
    viewport().scrollTop=0
    return false
  })
  // This tests composer occlusion, not offscreen size estimates. Use real
  // layout for the preceding bodies; the target and its observer stay unchanged.
  for(let n=1;n<21;n++){
    const body=viewport().querySelector<HTMLElement>('[data-msg-id="m'+n+'"] [data-row-body]')!
    body.style.contentVisibility='visible'
  }
  // Arm the observation only after placing m21 behind the composer.
  const bottom=()=>viewport().getBoundingClientRect().bottom-1
  viewport().scrollTop+=rect(21)!.bottom-bottom()
  held.resolve()
  await until('the mention answer is drawn',()=>!!pill())
  expect(Math.abs(rect(21)!.bottom-bottom())).toBeLessThan(1)
  const row=rect(21)!, list=viewport().getBoundingClientRect()
  expect(row.bottom).toBeLessThanOrEqual(list.bottom)
  expect(cards().top).toBeLessThan(list.bottom)
  expect(Math.max(0,cards().top-row.top)/row.height).toBeLessThan(0.5)
  expect(pill()?.textContent).toContain('2 mentions')
  await until('m21 above the composer',()=>{viewport().scrollTop+=rect(21)!.bottom-(cards().top-4);return rect(21)!.bottom<=cards().top})
  await settled()
  expect(pill()?.textContent).toContain('1 mention')
})

// A mention landing while the panel is unmounted, in the same opening, is still one of its stops once the panel is back.
it.each([1100,375])('a mention landing while the panel is unmounted is still reached at %i', async width=>{
  const {entry,show,list}=await open(width,2,21)
  // Away from the bottom, so the panel back keeps that place and the new mention lands out of view.
  await until('scrolled to the top',()=>{viewport().scrollTop=0;return !sees(40)})
  await settled()
  await show()
  announceLiveCalls([{chatId:'group',seq:41}])
  await show(entry,[...list,message({id:'m41',seq:41,chat_id:'group',sender_user_id:'sender',created_at:'2026-11-19T08:00:00Z',content:'Message 41.',to_user_ids:[who]})])
  await until('the panel is back',()=>!!harness.container.querySelector('[data-unread-stream-surface="main"] [data-msg-id]'))
  await settled()
  expect(sees(41)).toBe(false)
  const reached=new Set<number>()
  for(let press=0;press<4&&pill();press++){
    await page.getByRole('button',{name:/mention(s)? of you/}).click()
    await until('the press lands',()=>!pill()?.hasAttribute('aria-busy'))
    await settled()
    for(const seq of [7,21,41]) if(sees(seq)) reached.add(seq)
  }
  expect(reached.has(41)).toBe(true)
  expect(pill()).toBeNull()
})

// No count is drawn before the server answers for the opening's calls, however slow it is: not a number, not the plain
// pill. The list's count changing and the panel redrawn meanwhile ask nothing more; the answer is drawn as it is, once.
it.each([1100,375])('no pill until the server answers, then its count at once at %i', async width=>{
  const look=()=>document.querySelector<HTMLElement>('[data-unread-above]')?.textContent ?? 'none'
  const frames:string[]=[]
  const changes=new MutationObserver(()=>frames.push(look()))
  changes.observe(document.body,{subtree:true,childList:true,characterData:true})
  let sampling=true
  const frame=()=>{if(!sampling)return;frames.push(look());requestAnimationFrame(frame)}
  frame()
  const answer=Promise.withResolvers<void>()
  const {entry,show,chatsRef}=await open(width,1,21,false,{answer:answer.promise})
  chatsRef.current=[listed(2)]
  await show(entry)
  await show(entry)
  for(let i=0;i<30;i++) await new Promise(requestAnimationFrame)
  expect(frames.length).toBeGreaterThan(30)
  expect(frames.filter(text=>text!=='none')).toEqual([])
  const before=frames.length
  answer.resolve()
  await until('the answer is drawn',()=>!!pill())
  await settled()
  sampling=false
  changes.disconnect()
  expect(frames.slice(before).filter(text=>text!=='none'&&!text.includes('2 mentions'))).toEqual([])
  expect(readNextCalls).toHaveBeenCalledOnce()
  await clickTo(7)
  expect(pill()?.textContent).toContain('1 mention')
  await clickTo(21)
  expect(pill()).toBeNull()
  expect(readNextCalls).toHaveBeenCalledOnce()
})

// A mention seen in passing is taken from the pill, and only it: the one not yet seen stays, now below.
it.each([1100,375])('a mention seen in passing leaves the one not yet seen at %i', async width=>{
  await open(width,2,21)
  // Up past m21 without it ever being on screen: creep until it mounts above the view, jump it to below the view in one
  // step, then on in jumps (rows mounting above keep what is on screen where it is).
  await until('m21 mounted above the view',()=>{if(rect(21))return true;viewport().scrollTop-=40;return false})
  expect(rect(21)!.bottom).toBeLessThanOrEqual(viewport().getBoundingClientRect().top)
  viewport().scrollTop-=viewport().getBoundingClientRect().top-rect(21)!.top+viewport().clientHeight+50
  await until('m7 mounted above',()=>{if(rect(7))return true;viewport().scrollTop-=viewport().clientHeight;return false})
  await until('m7 seen in passing',()=>{
    const row=rect(7),view=viewport().getBoundingClientRect()
    if(row&&row.top>=view.top&&row.bottom<=view.bottom) return !!pill()?.textContent?.includes('1 mention')
    if(row) viewport().scrollTop+=row.top-view.top-40
    return false
  })
  await settled()
  expect(sees(21)).toBe(false)
  expect(pill()?.textContent).toContain('↓')
  expect(pill()?.textContent).toContain('1 mention')
  await clickTo(21)
  expect(readNextCalls).toHaveBeenCalledOnce()
  expect(pill()).toBeNull()
})

// A mention on screen with its top cut off, too little of it to count as seen: reaching it moves up, so the pill points up.
it.each([1100,375])('points up at a mention whose top is cut off at %i', async width=>{
  await open(width,1,0)
  await until('m7 mounted above',()=>{if(rect(7))return true;viewport().scrollTop-=viewport().clientHeight;return false})
  // Leave 40% of m7 showing at the top edge: its top above the view, under the 60% a read needs.
  await until('m7 straddles the top',()=>{
    const row=rect(7),view=viewport().getBoundingClientRect()
    const shown=row?row.bottom-view.top:0
    if(row&&row.top<view.top&&shown>0&&shown<row.height*0.6) return true
    if(row) viewport().scrollTop+=row.top+row.height*0.6-view.top
    return false
  })
  await settled()
  expect(rect(7)!.top).toBeLessThan(viewport().getBoundingClientRect().top)
  expect(pill()?.textContent).toContain('↑')
  expect(pill()?.textContent).toContain('1 mention')
})

// @@@row-placement: a mention that came into view on the way up was seen there, as its read was; no pill sends the reader back.
it.each([1100,375])('scrolling past a known mention counts it seen at %i', async width=>{
  await open(width,1,0)
  expect(pill()?.textContent).toContain('↑')
  // One step per painted frame: a row is seen as it is painted, and steps faster than frames could skip it unpainted.
  while(!sees(1)){viewport().scrollTop-=160;await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame)}
  await settled()
  expect(rect(7)!.top).toBeGreaterThan(viewport().getBoundingClientRect().top)
  expect(pill()).toBeNull()
  expect(readNextCalls).toHaveBeenCalledOnce()
})
// The list's count is not the pill's: a later count naming more calls than the server answered brings no pill back.
it.each([1100,375])('a late list count after the last press brings no pill back at %i', async width=>{
  const {entry,show,chatsRef}=await open(width,1,21,false,{calls:[7]})
  await clickTo(7)
  expect(pill()).toBeNull()
  chatsRef.current=[listed(2)]
  await show(entry)
  await settled()
  expect(pill()).toBeNull()
  expect(readNextCalls).toHaveBeenCalledOnce()
})
it.each([1100,375])('a list refresh while reading the first mention cannot replace the opening at %i', async width=>{
  const {entry,show,chatsRef}=await open(width,1,0)
  await clickTo(7)
  const changed = { message_id: 'm22', seq: 22 }
  chatsRef.current=[{...listed(2),first_call:changed,first_unread:changed}]
  await show(entry)
  await settled()
  expect(pill()).toBeNull()
  expect(readNextCalls).toHaveBeenCalledOnce()
})

const pagedMentions = Array.from({length:25}, (_,i)=>20+2*i)
const pagedRows = Array.from({length:69}, (_,i)=>message({
  id:'m'+(i+1), seq:i+1, chat_id:'group', sender_user_id:i%2?'sender':'other',
  created_at:'2026-11-19T08:00:00Z', content:i===68?('A plain trailing message.\n\n'.repeat(36)):'Message '+(i+1),
  to_user_ids:pagedMentions.includes(i+1)?[who]:[],
}))
const tailGap = () => viewport().scrollHeight - viewport().clientHeight - viewport().scrollTop

let pagedOpenings=0
async function openPagedMentions() {
  await page.viewport(1280,900)
  harness=createReactHarness()
  const first={message_id:'m20',seq:20}
  const group={...listed(25),next_message_seq:70,first_unread:first,first_call:first}
  const history=new ChatHistoryWindow(who)
  history.reset('group')
  await history.restoreAnchor(async()=>({messages:pagedRows.slice(0,40),hasNewer:true}))
  const release=Promise.withResolvers<void>()
  const fetchPage=vi.fn(async()=>{await release.promise;return pagedRows.slice(40)})
  const loadNewer=async()=>{await history.load('newer',fetchPage)}
  function Content(){
    const base=useChatStore()
    const window=useSyncExternalStore(history.subscribe,history.getSnapshot)
    return <ChatStoreProvider value={{...base,messages:window.messages,messageWindow:window,loadNewerMessages:loadNewer}}>
      <div style={{height:900,display:'flex',flexDirection:'column'}}><ChatAreaPanel viewportKey="mention-paged-tail"/></div>
    </ChatStoreProvider>
  }
  vi.mocked(readNextCalls).mockImplementation(async(_,after)=>pagedMentions.filter(n=>n>after).slice(0,20))
  const consume=vi.fn()
  // An opening of its own: a generation no opening of another test has.
  const generation=10000+(++pagedOpenings)
  const unreadEntry:CapturedUnreadEntry={chatId:'group',calls:25,generation,
    locator:{message_id:'m20',message_seq:20,first_call:first},consume}
  await renderWithAppProviders(harness,<Content/>,{chat:{chats:[group],activeChat:group,activeChatId:'group',unreadEntry,unreadOpening:{chatId:'group',generation,readThrough:first.seq-1}}})
  await until('the opening mention pill is present',()=>!!pill() && !!rect(40))
  await settled()
  return {fetchPage,history,release,consume}
}
// @@@row-placement: a mention that has been on screen by the read-mark rule is read, so the pill counts and jumps to the
// rest only. Shown is measured here with the same rule, from painted rects, after every move.
const shownMentions = new Set<number>()
// On screen is the list above the composer: the dock's cards float over the list's end and hide what is behind them.
function noteShown(){
  const list=viewport().getBoundingClientRect()
  const cards=harness.container.querySelector('[data-chat-bottom-dock]')?.lastElementChild?.getBoundingClientRect()
  const view={top:list.top,bottom:Math.min(list.bottom,cards?.top??list.bottom)}
  for(const seq of pagedMentions){
    const row=rect(seq)
    if(!row) continue
    const height=Math.max(0,Math.min(row.bottom,view.bottom)-Math.max(row.top,view.top))
    const entry={isIntersecting:height>0,intersectionRatio:row.height?height/row.height:0,intersectionRect:{height},rootBounds:{height:view.bottom-view.top}}
    if(messageSeen(entry as never)) shownMentions.add(seq)
  }
  return pagedMentions.filter(seq=>!shownMentions.has(seq))
}
function expectRemaining(){
  const remaining=noteShown()
  expect(pill()?.textContent ?? '', 'unread mentions '+remaining.join(',')).toMatch(new RegExp(' '+remaining.length+' mentions? of you'))
  return remaining
}
async function pressNextMention(){
  const [next]=expectRemaining()
  await clickTo(next!)
  expect(viewport().querySelector('[data-msg-id="m'+next+'"].msg-src-flash')).not.toBeNull()
  return next!
}
async function appendWhilePressing(){
  shownMentions.clear()
  const opened=await openPagedMentions()
  const pressed:number[]=[]
  while(expectRemaining()[0]!<=40) pressed.push(await pressNextMention())
  expect(pressed[0]).toBe(20)
  expect(opened.history.getSnapshot().messages).toHaveLength(40)
  viewport().scrollTop=viewport().scrollHeight
  await until('the newer page is pending at the end of the old window',()=>opened.fetchPage.mock.calls.length===1 && tailGap()<=1)
  await settled()
  expect(opened.history.getSnapshot().hasNewer).toBe(true)
  const remaining=expectRemaining()
  expect(remaining.length).toBeGreaterThan(0)
  const consumedBeforePage = opened.consume.mock.calls.length
  await act(async()=>opened.release.resolve())
  await until('29 newer rows have been appended',()=>opened.history.getSnapshot().messages.length===69 && !opened.history.getSnapshot().hasNewer)
  await settled()
  expect(tailGap()).toBeGreaterThan(80)
  expect(expectRemaining()).toEqual(remaining)
  return {opened,consumedBeforePage}
}

it('keeps all remaining mentions when the 40-row history window grows to 69 between jumps',async()=>{
  const {opened,consumedBeforePage}=await appendWhilePressing()
  expect(opened.consume).toHaveBeenCalledTimes(consumedBeforePage)
  while(noteShown().length) await pressNextMention()
  expect(shownMentions.has(pagedMentions[24]!)).toBe(true)
  await settled()
  expect(pill()).toBeNull()
})

// A press commits its count once: from the press until it lands and every remaining stop has reported, each frame shows
// the count before the press or the new one, never a value in between (a press here stepped 19 → 18 → 15).
it('a press shows the count before it until it settles, then the new count',async()=>{
  shownMentions.clear()
  await openPagedMentions()
  const count=()=>Number(pill()?.textContent?.match(/(\d+) mentions? of you/)?.[1] ?? 0)
  // Only presses inside the 40-row window: the fixture holds the newer page until a test releases it.
  let press=0
  for(; press<3 && (noteShown()[0] ?? Infinity)<=40; press++){
    const before=count(), drawn:number[]=[]
    let sampling=true
    const sample=()=>{if(!sampling)return;const now=count();if(drawn.at(-1)!==now)drawn.push(now);requestAnimationFrame(sample)}
    requestAnimationFrame(sample)
    await pressNextMention()
    await settled()
    sampling=false
    const after=noteShown().length
    expect(after).toBeLessThan(before)
    expect(drawn.filter(value=>value!==before),'counts drawn during press '+(press+1)).toEqual([after])
  }
  expect(press).toBeGreaterThan(0)
})

// A reveal of a message outside the loaded window waits for its window: the rows on screen stay drawn meanwhile. Only a
// list's first landing waits hidden (a jump to a mention not loaded blanked the list for 4–9 frames).
it.each([1100,375])('keeps the list drawn while a reveal waits for its message at %i', async width=>{
  await open(width,2,21)
  const frames:string[]=[]
  let sampling=true
  const sample=()=>{if(!sampling)return;frames.push(getComputedStyle(viewport()).visibility);requestAnimationFrame(sample)}
  requestAnimationFrame(sample)
  const reveal=requestUnreadMessageReveal({chatId:'group',locator:{message_id:'m99',message_seq:99,first_call:null}},()=>true,viewport()).catch(()=>{})
  await until('frames while the reveal waits',()=>frames.length>=20)
  sampling=false
  cleanups.push(()=>void reveal)
  expect(frames.filter(frame=>frame!=='visible')).toEqual([])
  expect(sees(40)).toBe(true)
})

// A whisper is no row on its conversation's channel: my own channel's first word of it is the live call.
it('a whisper that calls me is a stop once, its files once, and an old one said again is none',()=>{
  const said=(seq:number, more:Partial<NewMessage>={}, first=true):Announced=>({id:'group',first,message:{id:'w'+seq,seq,head_seq:null,mine:false,call:'explicit',whisper:true,send_group_id:null,
    preview:{id:'w'+seq,seq,created_at:'2026-11-19T08:00:00Z',sender_user_id:'sender'},...more}})
  const calls=whisperCallsOf([said(5), said(8), said(9,{send_group_id:'files'}), said(10,{send_group_id:'files'}),
    said(11,{},false), said(12,{mine:true}), said(13,{call:null}), said(14,{whisper:false})])
  expect(withLiveCalls(startCallStops('group',6),calls).live).toEqual([8,9])
})

// shuxue: a reply takes the list to the bottom, and the mentions above must still be there to step through. Only a
// mention seen on screen, or the ×, ends one.
it('keeps the mentions not seen when the reader reaches the real tail',async()=>{
  await appendWhilePressing()
  await until('scroll reaches the real tail of the appended page',()=>{
    if(tailGap()<=1 && sees(69)) return true
    viewport().scrollTop=viewport().scrollHeight
    return false
  })
  await settled()
  const left=expectRemaining()
  expect(left.length).toBeGreaterThan(0)
  for(const seq of left) expect(sees(seq)).toBe(false)
  await page.getByRole('button',{name:/dismiss/i}).click()
  await settled()
  expect(pill()).toBeNull()
})

// Q1203: the list had not heard of the new messages as the conversation opened (no first unread, no first call). The
// opening still asks the server for the calls after what the list had read, and only when the open shows messages past it.
async function openUnlisted(width:number, readThrough:number) {
  await page.viewport(width,700)
  harness=createReactHarness()
  let nav!: ReturnType<typeof useChatUnreadStreamNavigation>
  const chatsRef={current:[chat({id:'group',kind:'group',name:'Group',next_message_seq:readThrough+1,last_read_seq:readThrough,calls:0,first_call:null,first_unread:null})]}
  const deps={saw:vi.fn(),user:{id:who}, chatsRef, activeChatIdRef:{current:'group'},isChatOpen:()=>true,getMessageSnapshotEpoch:()=>1,setActiveChatId:vi.fn(),loadChats:vi.fn(),cancelChatOpenRef:{current:vi.fn()}}
  function Content(){
    const base=useChatStore()
    return <ChatStoreProvider value={{...base,unreadEntry:nav.entryFor('group'),unreadOpening:nav.openingFor('group')}}><div style={{height:600,display:'flex',flexDirection:'column'}}><ChatAreaPanel viewportKey={`mention-unlisted-${width}-${readThrough}`} mobile={width===375}/></div></ChatStoreProvider>
  }
  function Navigation({visible}:{visible:boolean}){nav=useChatUnreadStreamNavigation(deps);return visible?<Content/>:null}
  vi.mocked(readNextCalls).mockImplementation(async(_,after)=>[7,21].filter(n=>n>after))
  const show=(visible:boolean)=>renderWithAppProviders(harness,<Navigation visible={visible}/>,{chat:{chats:chatsRef.current,activeChat:chatsRef.current[0],activeChatId:'group',messages:rows(21),jumpToUnreadEntry:vi.fn()}})
  await show(false)
  await act(async()=>nav.beginChatOpen('group'))
  expect(nav.entryFor('group')).toBeNull()
  await show(true)
  await until('the tail',()=>!!rect(40))
  await settled()
}
it.each([1100,375])('a list that had not heard of the new messages as it opened still gets the pill at %i', async width=>{
  await openUnlisted(width,6)
  await until('the pill',()=>!!pill())
  await settled()
  expect(pill()?.textContent).toContain('↑ 2 mentions')
  expect(readNextCalls).toHaveBeenCalledWith('group',6)
  await clickTo(7)
  await clickTo(21)
  expect(pill()).toBeNull()
})
it.each([1100,375])('an opening with nothing past what the list had read asks nothing at %i', async width=>{
  await openUnlisted(width,40)
  for(let i=0;i<10;i++) await new Promise(requestAnimationFrame)
  expect(readNextCalls).not.toHaveBeenCalled()
  expect(pill()).toBeNull()
})
