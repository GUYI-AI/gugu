// @vitest-environment jsdom
// The cold review Q995's probe (a topic list naming a topic this device never read), moved here as it was, with its
// old-to-new case made an assertion; imports nothing here uses dropped.
import { afterEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { createReactHarness, renderWithAppProviders } from '../../support/testHarness'
import { requestResult } from '../../../apps/desktop/src/lib/indexedDbHandle'
import { ingestMessages, initializeMessages } from '../../../apps/desktop/src/lib/messageIngest'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import { desktopIpc } from '../../../apps/desktop/src/platform/desktopIpc'

vi.mock('../../../apps/desktop/src/lib/topics', () => ({topicService:{listTopicsOfChat: vi.fn()}}))
const {topicService}=await import('../../../apps/desktop/src/lib/topics')
const {useTopicsOfChat,topicsOfChat}=await import('../../../apps/desktop/src/hooks/useTopics')
const owner='viewer',g='source'
const read=vi.mocked(topicService.listTopicsOfChat)
let h: ReturnType<typeof createReactHarness>, factory:IDBFactory
let latest:ReturnType<typeof useTopicsOfChat>
const row=(id:string, member=false)=>({chat_id:id,name:'Topic '+id,source_message_id:'anchor'+id,creator_user_id:'another',last_message_at:null,message_count:1,participant_count:1,is_participant:member})
function Surface(){
  latest=useTopicsOfChat(g)
  return <div>{latest.error??(latest.topics?.map(t=>t.name).join(',')??'loading')}</div>
}
function fresh(){
  factory=new IDBFactory()
  vi.stubGlobal('indexedDB',factory);vi.stubGlobal('IDBKeyRange',IDBKeyRange)
  expect(desktopIpc()).toBe(null);initializeMessages(owner);h=createReactHarness();read.mockReset()
}
const barrier=async()=>{await ingestMessages(owner,{writes:[],revisions:[]} as never)}
async function observe(label:string){
  await act(async()=>{await Promise.resolve();await new Promise(resolve=>setTimeout(resolve,0))})
  await barrier()
  const db=await requestResult(factory.open('gugu.messages.v1'))
  const tx=db.transaction(['access','tombstones','messages'],'readonly')
  const [access,ts,ms]=await Promise.all(['access','tombstones','messages'].map(n=>requestResult(tx.objectStore(n).getAll())))
  db.close()
  const info={label,text:h.container.textContent,error:latest.error,loading:latest.loading,anchors:[...latest.bySourceMessageId!.keys()],
    access:access.map(v=>[v.chatId,v.sourceChatId]),departed:ts.filter(v=>!v.messageId).map(v=>v.chatId),messages:ms.map(v=>v.id),
    calls:read.mock.calls.map(c=>c.slice(0,2))}
  console.log('Q995',JSON.stringify(info))
  expect(info.error).toBe(null);expect(info.loading).toBe(false)
  return info
}
async function show(){
  await renderWithAppProviders(h,<Surface/>,{auth:{id:owner}})
}
async function whole(){await act(async()=>{await topicsOfChat.refresh(g)})}
afterEach(()=>{h?.cleanup();vi.unstubAllGlobals();vi.clearAllMocks()})
it('a single cold topic has its source relationship after the write barrier',async()=>{
  fresh();read.mockResolvedValue([row('cold')]);await show()
  const result=await observe('need-source')
  expect(result.text).toBe('Topic cold');expect(result.access).toEqual([['cold',g]])
})
it('a topic the list now names instead of an old one: its source noted and the old one\'s history gone, in that whole read', async () => {
  fresh()
  const message = messageItemFromRow({ id: 'old-1', chat_id: 'old', sender_user_id: owner, seq: 1, content_type: 'text', content: 'sample', created_at: '2026-12-01T00:00:00Z' }, owner)!
  await ingestMessages(owner, { writes: [{ type: 'put', message }] })
  read.mockResolvedValue([row('old')]); await show()
  expect((await observe('initial')).access).toEqual([['old', g]])
  read.mockResolvedValue([row('new')]); await whole()
  const after = await observe('new')
  expect(after.text).toBe('Topic new')
  expect(after.access).toContainEqual(['new', g])
  expect(after.messages).toEqual([])
})
