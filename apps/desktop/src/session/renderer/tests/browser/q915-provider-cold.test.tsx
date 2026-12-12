import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { chat, createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/messages/messageStar', async original => ({ ...await original<object>(), useMessageStarred: () => false }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

import { watchLiveCalls, liveCallsOf } from '@/lib/messages/liveCalls'
import { readNextCalls } from '@/lib/messages/nextCalls'
import { conversationOpened, heldConversationEv, readConversationEvent } from '@/lib/conversationChannel'
vi.mock('@/lib/messages/nextCalls', () => ({ NEXT_CALLS_BATCH: 20, readNextCalls: vi.fn() }))

import { useReportChatOnScreen, isChatOnScreen } from '@/lib/onScreenChat'
import { writeRead } from '@/lib/readWriter'
vi.mock('@/lib/chatSnapshotPublication',async orig=>({...await orig<object>(),publishChatSnapshot:vi.fn(async()=>{})}))
vi.mock('@/lib/readWriter',async orig=>({...await orig<object>(),writeRead:vi.fn(async()=>{})}))
const who = 'user-1'
const call = {message_id: 'm7', seq: 7}
const listed = (calls: number) => chat({id:'group',kind:'group',name:'Group',next_message_seq:calls===1?21:31,first_call:call,first_unread:call,calls})
const rows = (second:number) => Array.from({length:30}, (_,i) => message({id:'m'+(i+1),seq:i+1, chat_id:'group', sender_user_id:'sender',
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

import { ChatProvider } from '@/store/chat'
import { useChatStore, type ChatContextValue } from '@/store/chatContext'
import { initializeMessageWindows, setMessageWindow } from '@/lib/messageWindows'
import { openConversation } from '@/lib/conversationReads'

type Projection = typeof import('@/store/chatListProjection').useChatProjectionBinding
type StartPorts = {
  setChats: (rows: ReturnType<typeof chat>[]) => void
  setChatsLoad: (value: 'idle') => void
  repositoryRef: {current: unknown}
  coordinatorRef: {current: unknown}
}
const rig=vi.hoisted(()=>({
  port: {} as StartPorts,
  publish: null! as ReturnType<Projection>['publish'],
  store: {} as ChatContextValue,
  canAck: (_id:string):boolean => false,
  listeners:new Map<string,(payload:unknown)=>void>(),joins:[] as (()=>void)[],
  repo:{accountId:'user-1',transaction:async()=>{},snapshot:()=>({identity:[{id:'sender'},{id:'user-1'}],chat:[]})},
  coordinator:{subscribe:()=>()=>{},stop:()=>{}},
}))
vi.mock('@/store/accountStartBeat',()=>({useAccountStartBeat:(_id:string,ports:StartPorts)=>{
  rig.port=ports
  ports.repositoryRef.current=rig.repo
  ports.coordinatorRef.current=rig.coordinator
}}))
vi.mock('@/store/chatOutboxWiring',()=>({createOutboxWiring:()=>({restoreAndWatch:()=>()=>{},dispose:()=>{}}),bindOutboxActions:()=>({})}))
vi.mock('@/lib/systemPermissions',()=>({requestAlertPermissionOnce:()=>{}}))
vi.mock('@/lib/conversationReads',()=>({openConversation:vi.fn(),conversationEventsSince:vi.fn(),refreshStoredRange:vi.fn()}))
vi.mock('@/store/chatListProjection',async orig=>{
  const actual=await orig<typeof import('@/store/chatListProjection')>()
  return {...actual,useChatProjectionBinding:(deps:Parameters<Projection>[0])=>{
    const binding=actual.useChatProjectionBinding(deps)
    rig.publish=binding.publish
    rig.canAck=deps.canAcknowledge
    return {...binding,attach:()=>()=>{}}
  }}
})
vi.mock('@/lib/chatLineChannel',async orig=>{
  const actual=await orig<typeof import('@/lib/chatLineChannel')>()
  return {...actual,attachChatLine:(line:Parameters<typeof actual.attachChatLine>[0])=>actual.attachChatLine(line,{
    subscribe:(topic,name,cb,o)=>{rig.listeners.set(topic+'|'+name,cb);rig.joins.push(o.onSubscribed);return name},unsubscribe:()=>{}
  })}
})

function Panel({width}:{width:number}){
  const store=useChatStore()
  rig.store=store
  useReportChatOnScreen(store.activeChatId)
  return <div style={{height:600,display:'flex',flexDirection:'column'}}><ChatAreaPanel viewportKey="provider-cold-915" mobile={width===375}/></div>
}
let stop=()=>{}
afterEach(()=>{stop();harness.cleanup();vi.mocked(readNextCalls).mockReset();vi.mocked(openConversation).mockReset();rig.listeners.clear();rig.joins.length=0;vi.mocked(writeRead).mockClear()})
it.each([[1100,true],[375,true],[1100,false],[375,false]] as const)('ChatProvider, width %i, snapshot commits first %s',async(width,commitFirst)=>{
  await page.viewport(width,700)
  initializeMessageWindows(who)
  const list=rows(21)
  const release=Promise.withResolvers<void>()
  const announced=vi.fn()
  stop=watchLiveCalls(announced)
  vi.mocked(readNextCalls).mockImplementation(async(_,after)=>[21].filter(n=>n>after))
  vi.mocked(openConversation).mockImplementation(async()=>{
    await release.promise
    setMessageWindow(who,'group',null,list)
    return {ev:30,latestSeq:30,viewV:1,room:{roster:1,settings:1,tasks:1,announcements:1},reads:{}}
  })
  harness=createReactHarness()
  await renderWithAppProviders(harness,<ChatProvider><Panel width={width}/></ChatProvider>)
  const listedRow=(n:number)=>({...listed(n),read_state_version:3})
  await act(async()=>{rig.port.setChats([listedRow(1)]);rig.port.setChatsLoad('idle')})
  await act(async()=>{rig.store.setActiveChatId('group')})
  expect(rig.store.unreadEntry?.calls).toBe(1)
  expect(isChatOnScreen('group')).toBe(true)
  expect(rig.canAck('group')).toBe(true)
  for(const join of rig.joins)join()
  await until('pending open',()=>vi.mocked(openConversation).mock.calls.length===1)
  const raw={ev:21,row:{...list[20],ev:21,deliveries:[],delivery_blocks:[],deleted_at:null,is_whisper:false,thread_root_id:null}}
  const event=readConversationEvent('group','message',raw,who)
  if(event.kind!=='message')throw Error('unexpected event')
  expect(liveCallsOf([event.message],who)).toEqual([{chatId:'group',seq:21}])
  rig.listeners.get('chat:group|message')!(raw)
  const publish=async()=>act(async()=>{await rig.publish([listedRow(2)],[], {requestSeq:1,notify:false})})
  if(!commitFirst)await publish()
  expect(rig.store.activeChat?.calls).toBe(commitFirst ? 1 : 2)
  await act(async()=>{release.resolve();await conversationOpened(who,'group')})
  expect(heldConversationEv(who,'group')).toBe(30)
  expect(rig.store.messages.length).toBe(30)
  expect(rig.store.activeChat?.last_read_seq).toBe(30)
  expect(rig.store.activeChat?.calls).toBe(0)
  expect(announced).not.toHaveBeenCalled()
  const afterCommit={version:rig.store.activeChat?.read_state_version,through:rig.store.activeChat?.last_read_seq,calls:rig.store.activeChat?.calls}
  if(commitFirst)await publish()
  await until('m30 tail and pill',()=>!!pill()&&!!rect(30))
  await settled()
  expect(sees(21)).toBe(false)
  expect(sees(7)).toBe(false)
  expect(pill()?.textContent).toContain('2 mentions')
  expect(announced).toHaveBeenCalledTimes(commitFirst ? 1 : 0)
  const afterPublish={version:rig.store.activeChat?.read_state_version,through:rig.store.activeChat?.last_read_seq,calls:rig.store.activeChat?.calls}
  expect(afterCommit).toEqual({version:4,through:30,calls:0})
  expect(afterPublish).toEqual(afterCommit)
  expect(rig.store.activeChat?.first_call).toBeNull()
  await clickTo(7)
  expect(readNextCalls).not.toHaveBeenCalled()
  expect(pill()?.textContent).toContain('↓ 1 mention')
  expect(sees(21)).toBe(false)
  expect(pill()).not.toBeNull()
  await clickTo(21)
  expect(readNextCalls).toHaveBeenCalledOnce()
  expect(readNextCalls).toHaveBeenCalledWith('group',7)
  expect(pill()).toBeNull()
})
