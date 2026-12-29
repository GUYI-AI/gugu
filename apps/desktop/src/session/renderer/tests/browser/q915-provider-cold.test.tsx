import { account } from './mentionOpeningAccount'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
vi.mock('@/lib/messages/messageStar', async original => ({ ...await original<object>(), useMessageStarred: () => false }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

import { watchLiveCalls, liveCallsOf } from '@/lib/messages/liveCalls'
import { readNextCalls } from '@/lib/messages/nextCalls'
import { conversationOpened, heldConversationEv, readConversationEvent, reopenConversation } from '@/lib/conversationChannel'
vi.mock('@/lib/messages/nextCalls', () => ({ NEXT_CALLS_BATCH: 20, readNextCalls: vi.fn() }))

import { useReportChatOnScreen, isChatOnScreen } from '@/lib/onScreenChat'
import { writeRead } from '@/lib/readWriter'
vi.mock('@/lib/readWriter',async orig=>({...await orig<object>(),writeRead:vi.fn(async()=>{})}))
const who = 'user-1'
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
import { initializeMessageWindows, messageWindow } from '@/lib/messageWindows'
import { ingestMessages } from '@/lib/messageIngest'
import { openConversation } from '@/lib/conversationReads'

const rig=vi.hoisted(()=>({
  store: {} as ChatContextValue,
}))
vi.mock('@/lib/identityReadAdapter', async orig => ({ ...await orig<object>(), readDisplayIdentities: async () => [] }))
vi.mock('@/store/chatOutboxWiring',()=>({createOutboxWiring:()=>({restoreAndWatch:()=>()=>{},dispose:()=>{}}),bindOutboxActions:()=>({})}))
vi.mock('@/lib/systemPermissions',()=>({requestAlertPermissionOnce:()=>{}}))
vi.mock('@/lib/conversationReads', async original => ({
  ...await original<object>(),
  openConversation: vi.fn(), conversationEventsSince: vi.fn(), refreshStoredRange: vi.fn(), prepareUnreadOpen: vi.fn(),
}))
function Panel({width}:{width:number}){
  const store=useChatStore()
  rig.store=store
  useReportChatOnScreen(store.activeChatId)
  return <div style={{height:600,display:'flex',flexDirection:'column'}}><ChatAreaPanel viewportKey="provider-cold-915" mobile={width===375}/></div>
}
let stop=()=>{}
afterEach(()=>{stop();harness.cleanup();vi.mocked(readNextCalls).mockReset();vi.mocked(openConversation).mockReset();account.listeners.clear();vi.mocked(writeRead).mockClear()})
it.each([[1100,true],[375,true],[1100,false],[375,false]] as const)('ChatProvider, width %i, snapshot commits first %s',async(width,commitFirst)=>{
  await page.viewport(width,700)
  account.latest=20
  initializeMessageWindows(who)
  // @@@cold - a case starts with nothing stored: opening a conversation reads its stored messages before asking the server,
  // and the store outlives the case before.
  await ingestMessages(who,'clear')
  const list=rows(21)
  const release=Promise.withResolvers<void>()
  const announced=vi.fn()
  stop=watchLiveCalls(announced)
  vi.mocked(readNextCalls).mockImplementation(async(_,after)=>[7,21].filter(n=>n>after))
  vi.mocked(openConversation).mockImplementation(async()=>{
    await release.promise
    await ingestMessages(who,{writes:list.map(message=>({type:'put',message})),ranges:[{chatId:'group',threadRootId:null,fromSeq:1,toSeq:30,ev:30}]})
    return {ev:30,latestSeq:30,viewV:1,room:{roster:1,settings:1,tasks:1,announcements:1},reads:{}}
  })
  harness=createReactHarness()
  await renderWithAppProviders(harness,<ChatProvider><Panel width={width}/></ChatProvider>)
  await until('account list',()=>rig.store.chats.some(c=>c.id==='group'))
  await act(async()=>{rig.store.setActiveChatId('group')})
  expect(rig.store.unreadEntry?.calls).toBe(1)
  expect(isChatOnScreen('group')).toBe(true)
  expect(account.atEnd('group')).toBe(true)
  await until('pending open',()=>vi.mocked(openConversation).mock.calls.length===1)
  const raw={ev:21,row:{...list[20],ev:21,deliveries:[],delivery_blocks:[],deleted_at:null,is_whisper:false,thread_root_id:null}}
  const event=readConversationEvent('group','message',raw,who)
  if(event.kind!=='message')throw Error('unexpected event')
  expect(liveCallsOf([event.message],who)).toEqual([{chatId:'group',seq:21}])
  account.listeners.get('chat:group|message')!(raw)
  const publish=async()=>act(async()=>{account.latest=30;await account.list.refresh()})
  if(!commitFirst)await publish()
  expect(rig.store.activeChat?.calls).toBe(commitFirst ? 1 : 2)
  await act(async()=>{release.resolve();await conversationOpened(who,'group')})
  expect(heldConversationEv(who,'group')).toBe(30)
  expect(rig.store.messages.length).toBe(30)
  expect(rig.store.activeChat?.last_read_seq).toBe(30)
  expect(rig.store.activeChat?.calls).toBe(0)
  expect(announced).not.toHaveBeenCalled()
  const afterCommit={version:account.table.get('group')?.seat.read?.value.version,local:account.table.get('group')?.mine.read,through:rig.store.activeChat?.last_read_seq,calls:rig.store.activeChat?.calls}
  if(commitFirst)await publish()
  await until('m30 tail and pill',()=>!!pill()&&!!rect(30))
  await settled()
  expect(sees(21)).toBe(false)
  expect(sees(7)).toBe(false)
  expect(pill()?.textContent).toContain('2 mentions')
  expect(announced).not.toHaveBeenCalled()
  const afterPublish={version:account.table.get('group')?.seat.read?.value.version,local:account.table.get('group')?.mine.read,through:rig.store.activeChat?.last_read_seq,calls:rig.store.activeChat?.calls}
  expect(afterCommit).toEqual({version:3,local:30,through:30,calls:0})
  expect(afterPublish).toEqual(afterCommit)
  expect(rig.store.activeChat?.first_call).toBeNull()
  await clickTo(7)
  expect(pill()?.textContent).toContain('↓ 1 mention')
  expect(sees(21)).toBe(false)
  expect(pill()).not.toBeNull()
  await clickTo(21)
  expect(readNextCalls).toHaveBeenCalledOnce()
  expect(readNextCalls).toHaveBeenCalledWith('group',6)
  expect(pill()).toBeNull()
})

// Rows 1–20 stored before the group is chosen: the opening's calls are read on them at once and answer only 7. Mention 21
// reaches the server before the first snapshot (through 30) and is never announced live; that snapshot's publication
// reads the opening's calls again, so the pill still offers 21 (review of the removed open gate, warm window).
it.each([[1100,true],[375,true],[1100,false],[375,false]] as const)('ChatProvider, width %i, warm window, first open fails %s',async(width,fails)=>{
  await page.viewport(width,700)
  account.latest=20
  await ingestMessages(who,'clear')
  initializeMessageWindows(who)
  const list=rows(21)
  const announced=vi.fn()
  stop=watchLiveCalls(announced)
  let server=[7]
  vi.mocked(readNextCalls).mockImplementation(async(_,after)=>server.filter(n=>n>after))
  const release=Promise.withResolvers<void>()
  let opens=0
  vi.mocked(openConversation).mockImplementation(async()=>{
    await release.promise
    if(fails&&++opens===1) throw new Error('the first open fails')
    await ingestMessages(who,{writes:list.map(message=>({type:'put',message})),ranges:[{chatId:'group',threadRootId:null,fromSeq:1,toSeq:30,ev:30}]})
    return {ev:30,latestSeq:30,viewV:1,room:{roster:1,settings:1,tasks:1,announcements:1},reads:{}}
  })
  vi.spyOn(console,'error').mockImplementation(()=>{})
  harness=createReactHarness()
  await renderWithAppProviders(harness,<ChatProvider><Panel width={width}/></ChatProvider>)
  await until('account list',()=>rig.store.chats.some(c=>c.id==='group'))
  await ingestMessages(who,{writes:list.slice(0,20).map(message=>({type:'put',message})),ranges:[{chatId:'group',threadRootId:null,fromSeq:1,toSeq:20,ev:20}]})
  expect(messageWindow(who,'group')?.map(row=>row.seq)).toEqual(list.slice(0,20).map(row=>row.seq))
  await act(async()=>{rig.store.setActiveChatId('group')})
  await until('the early read',()=>vi.mocked(readNextCalls).mock.calls.length===1)
  await act(async()=>{expect(await vi.mocked(readNextCalls).mock.results[0]!.value).toEqual([7])})
  expect(readNextCalls).toHaveBeenCalledWith('group',6)
  server=[7,21]
  account.listeners.get('chat:group|message')!({ev:21,row:{...list[20],ev:21,deliveries:[],delivery_blocks:[],deleted_at:null,is_whisper:false,thread_root_id:null}})
  await act(async()=>{release.resolve();await conversationOpened(who,'group').catch(()=>{})})
  if(fails) await act(async()=>{await reopenConversation(who,'group')})
  await until('m30 tail and pill',()=>!!rect(30)&&!!pill()?.textContent?.includes('2 mentions'))
  await settled()
  expect(announced).not.toHaveBeenCalled()
  expect(sees(21)).toBe(false)
  await clickTo(7)
  expect(pill()?.textContent).toContain('1 mention')
  await clickTo(21)
  expect(pill()).toBeNull()
  expect(readNextCalls).toHaveBeenCalledTimes(2)
})
