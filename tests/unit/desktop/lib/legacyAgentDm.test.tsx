// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { normalizeDeviceRow } from '@gugu/core/cloud/devices'
import { isChatListed } from '@gugu/core/shared/ui/chatModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { installOwnedAgentEntry, ownedAgentConversation } from '@/lib/ownedAgentConversation'
import { oneListShows, useAgentHomes } from '@/lib/sidebarOneList'
import {
  directoryDevices, directoryRows, liveDeviceSessions, publishDirectoryDevices, removeDeviceSessions, updateDeviceSessions,
} from '@/session/renderer/lib/remote-sessions/session-directory'
import { chat, createReactHarness, device } from '../../../support/testHarness'

const parentHost = 'parent-host'
const childHost = 'child-host'
const task = (id: string, parentConversationId: string | null, bornInChatId: string | null): SessionpageSessionSummary => ({
  conversationId: id, projectId: 'p', title: id, agent: { userId: id }, parentConversationId, bornInChatId,
  harness: 'codex', runtime: 'acp', agentStatus: null, lastInteractedAt: null, supported: true,
})
const child = task('child', 'root', null)
const leaf = task('leaf', 'child', null)
const dms = [child, leaf].map(({ conversationId: id }) => chat({ id: 'dm-' + id, peer_user_id: id }))
const source = chat({ id: 'source', kind: 'dm', peer_user_id: 'person' })
let ui: ReturnType<typeof createReactHarness>
let uninstall: () => void

function Rows({ chats }: { chats: ChatItem[] }) {
  const homes = useAgentHomes(chats, [])
  return <>{dms.map(dm => oneListShows(dm, isChatListed(dm, { activeChatId: dms[0].id }), homes)
    ? <span key={dm.id} data-dm={dm.id} /> : null)}</>
}
const shown = () => [...ui.container.querySelectorAll<HTMLElement>('[data-dm]')].map(el => el.dataset.dm)

beforeEach(() => {
  ui = createReactHarness()
  uninstall = installOwnedAgentEntry({ owns: id => id === 'child' || id === 'leaf', open: () => false })
  publishDirectoryDevices([device(parentHost, []), device(childHost, [])])
  updateDeviceSessions(childHost, { sessions: [child, leaf], cached: false, loading: false })
})
afterEach(() => {
  ui.cleanup()
  uninstall()
  removeDeviceSessions(parentHost)
  removeDeviceSessions(childHost)
  publishDirectoryDevices([])
})

it('keeps both DMs when the root created from a private task card arrives', async () => {
  await ui.render(<Rows chats={[source, ...dms]} />)
  expect(shown()).toEqual(['dm-child', 'dm-leaf'])
  await act(async () => updateDeviceSessions(parentHost, {
    sessions: [task('root', null, source.id)], cached: false, loading: false,
  }))
  expect(shown()).toEqual(['dm-child', 'dm-leaf'])
})

it('requires a known DM source and keeps group and topic roots nested', async () => {
  updateDeviceSessions(parentHost, { sessions: [task('root', null, source.id)], cached: false, loading: false })
  const group = chat({ id: 'group', kind: 'group' })
  for (const chats of [dms, [chat({ id: source.id, kind: 'group' }), ...dms],
    [group, chat({ id: source.id, kind: 'topic', source_chat_id: group.id }), ...dms]]) {
    await ui.render(<Rows chats={chats} />)
    expect(shown()).toEqual([])
  }
  await ui.render(<Rows chats={[source, ...dms]} />)
  expect(shown()).toEqual(['dm-child', 'dm-leaf'])
})

it.each([null, 'source'])('keeps the online child and grandchild through parent heartbeat and reconnect, source %s', async bornInChatId => {
  const root = task('root', null, bornInChatId)
  const publish = (online: boolean, cached: boolean) => {
    const parent = normalizeDeviceRow({ ...device(parentHost, []), status: online ? 'online' : 'offline',
      session_digest: [{ conversationId: 'root', title: 'Root', bornInChatId }] })
    publishDirectoryDevices([parent, device(childHost, [])])
    updateDeviceSessions(parentHost, { sessions: cached ? [] : [root], cached, loading: cached })
  }
  publish(true, false)
  await ui.render(<Rows chats={[source, ...dms]} />)
  const stages = [shown()]
  for (const [online, cached] of [[false, true], [true, true], [true, false]] as const) {
    await act(async () => publish(online, cached))
    stages.push(shown())
    const rows = directoryRows(directoryDevices(), liveDeviceSessions())
    expect(await ownedAgentConversation('child', { rows, localContext: async () => null, onPhone: () => false }))
      .toMatchObject({ kind: 'remote', deviceId: childHost, session: { conversationId: 'child' } })
  }
  expect(stages).toEqual(Array(4).fill(['dm-child', 'dm-leaf']))
})

it('never treats a missing or invalid birth field in a heartbeat as confirmed ungrouped', async () => {
  for (const fields of [{}, { bornInChatId: false }, { bornInChatId: '' }, { bornInChatId: 'unknown' }]) {
    const parent = normalizeDeviceRow({ ...device(parentHost, []), status: 'offline',
      session_digest: [{ conversationId: 'root', title: 'Root', ...fields }] })
    await act(async () => publishDirectoryDevices([parent, device(childHost, [])]))
    await ui.render(<Rows chats={dms} />)
    expect(shown()).toEqual([])
  }
})
