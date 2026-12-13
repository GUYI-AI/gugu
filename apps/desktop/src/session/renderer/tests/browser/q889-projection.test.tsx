import { joinedChat } from './mentionOpeningConnection'
import { account } from './mentionOpeningAccount'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import type { CapturedUnreadEntry } from '@/lib/chatUnreadLocator'
import { chat, createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

import { ChatStoreProvider, useChatStore } from '@/store/chatContext'
import { useChatUnreadStreamNavigation } from '@/lib/chatUnreadStreamNavigation'
import { watchLiveCalls, liveCallsOf } from '@/lib/messages/liveCalls'
import { readNextCalls } from '@/lib/messages/nextCalls'
import { attachChatLine } from '@/lib/chatLineChannel'
import { conversationOpened, heldConversationEv, readConversationEvent } from '@/lib/conversationChannel'
vi.mock('@/lib/messages/nextCalls', () => ({ NEXT_CALLS_BATCH: 20, readNextCalls: vi.fn() }))

import { createAccountList } from '@/lib/sync/accountList'
import { createAccountListeners } from '@/lib/account/accountLog'
import { requests } from '@/lib/connection/clock'
import { openImRepository } from '@/lib/imRepository'
import { useReportChatOnScreen, isChatOnScreen } from '@/lib/onScreenChat'
import { maxMainlineSeq } from '@/store/chatMessageWindow'
import { writeRead } from '@/lib/readWriter'
vi.mock('@/lib/readWriter',async orig=>({...await orig<object>(),writeRead:vi.fn(async()=>{})}))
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
async function open(width:number, count:number, second:number, race=false, leaveTail=false) {
  await page.viewport(width,700)
  harness=createReactHarness()
  let nav: ReturnType<typeof useChatUnreadStreamNavigation>
  const chatsRef={current:[listed(count)]}
  const deps={saw:vi.fn(),user:{id:who}, chatsRef, activeChatIdRef:{current:'group'},isChatOpen:()=>true,getMessageSnapshotEpoch:()=>1,setActiveChatId:vi.fn(),loadChats:vi.fn(),cancelChatOpenRef:{current:vi.fn()}}
  const follow=vi.fn()
  const bp={
    canAcknowledge:()=>follow.mock.calls.at(-1)?.[0]===true && !nav.ownsChat('group'),
    setChats:vi.fn((rows:typeof chatsRef.current)=>{chatsRef.current=rows})}
  account.latest=20
  const repository=await openImRepository(who)
  const binding=createAccountList({repository,listeners:createAccountListeners(requests),publish:bp.setChats,load:vi.fn(),
    removed:vi.fn(),unreadable:vi.fn(),alerts:()=>({chatMessages:false,chatSound:false}),
    atEnd:bp.canAcknowledge,newest:()=>maxMainlineSeq(list)})
  cleanups.push(()=>{binding.stop();void repository.close()})
  await binding.refresh()
  bp.setChats.mockClear()
  function Navigation({visible}:{visible:boolean}){
    nav=useChatUnreadStreamNavigation(deps)
    useReportChatOnScreen(visible?'group':null)
    return visible?<Content/>:null
  }
  // This fixture ends off the tail. Keep its saved position out of other tests' default group viewport.
  function Content(){
    const base=useChatStore()
    return <ChatStoreProvider value={{...base,unreadEntry:nav.entryFor('group'),unreadOpening:nav.openingFor('group')}}><div style={{height:600,display:'flex',flexDirection:'column'}}><ChatAreaPanel viewportKey="q889-project" mobile={width===375}/></div></ChatStoreProvider>
  }
  const list = rows(second)
  const show = async (entry?: CapturedUnreadEntry | null) => renderWithAppProviders(harness,<Navigation visible={!!entry}/>,{chat:{chats:chatsRef.current,activeChat:chatsRef.current[0],activeChatId:'group', messages:list, setFollowingTail:follow, unreadEntry:entry??null,unreadOpening:entry?{chatId:'group',generation:entry.generation,readThrough:entry.locator.message_seq-1}:null,jumpToUnreadEntry:vi.fn()}})
  await show()
  await act(async()=>nav.beginChatOpen('group'))
  const entry=nav!.entryFor('group')!
  expect(entry.calls).toBe(count)
  vi.mocked(readNextCalls).mockImplementation(async(_,after) => [7,second].filter(n=>n>after))
  if(race){
    // The open response already includes the queued event: only the server's calls of the opening hold it.
    const announced=vi.fn()
    cleanups.push(watchLiveCalls(announced))
    const events = new Map<string,(data:unknown)=>void>()
    const failed=vi.fn()
    const detach=attachChatLine({current:vi.fn(),userId:who,chatId:'group',threadRootId:()=>null,memberReadSeqsChatRef:{current:'group'},readMemberReadSeqs:()=>({}),setMemberReadSeqs:vi.fn(),setThreadMessages:vi.fn(),noteCommittedMessages:vi.fn(),failed,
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
    // The list refresh is published after the open response, while the group is on screen.
    nav!.finishChatOpen('group')
  }
  await show(entry)
  await until('pill and tail',()=>!!pill() && !!rect(40))
  await settled()
  expect(nav!.entryFor('group')).toBe(entry)
  expect(sees(7)).toBe(false)
  expect(sees(second)).toBe(false)
  expect(isChatOnScreen('group')).toBe(true)
  expect(bp.canAcknowledge()).toBe(true)
  if(leaveTail){
    viewport().scrollTop-=300
    await until('leave tail before publication',()=>!bp.canAcknowledge())
    await settled()
  }
  expect(sees(second)).toBe(false)
  vi.mocked(writeRead).mockClear()
  await act(async()=>{account.latest=40;await binding.refresh()})
  const projected=chatsRef.current[0]!
  expect(bp.setChats).toHaveBeenCalledOnce()
  expect(projected.calls).toBe(leaveTail?2:0)
  expect(projected.first_call?.seq??null).toBe(leaveTail?7:null)
  expect(projected.last_read_seq).toBe(leaveTail?6:40)
  expect(vi.mocked(writeRead).mock.calls.length).toBe(leaveTail?0:1)
  await show(entry)
  await settled()
  expect(nav!.entryFor('group')).toBe(entry)
  return {entry,show,chatsRef,list,projected}
}
it.each([[1100,false],[375,false],[1100,true],[375,true]] as const)('open snapshot with list publication at %i, left tail %s',async(width,left)=>{
  await open(width,1,21,true,left)
  expect(pill()?.textContent).toContain('2 mentions')
  await clickTo(7)
  expect(sees(21)).toBe(false)
  expect(pill()).not.toBeNull()
  await clickTo(21)
  expect(readNextCalls).toHaveBeenCalledWith('group',6)
  expect(pill()).toBeNull()
})
