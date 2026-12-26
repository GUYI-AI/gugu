// @vitest-environment jsdom
// One rule decides that a chat is my agent's conversation (its task), not an IM chat: agentConversationOf. The sidebar,
// opening a chat and a chat block restored after a restart all ask it, so they never disagree about a conversation.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  retiredId: null as string | null,
  // Peers whose DM a test declares to be an agent's conversation regardless of ownership: proves every path asks the one rule.
  declared: new Set<string>(),
  findSession: vi.fn(),
  forget: vi.fn(),
}))

vi.mock('@/lib/agents/ownedAgentConversation', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../apps/desktop/src/lib/agents/ownedAgentConversation')>()
  return {
    ...actual,
    ownedAgentConversation: mocks.findSession,
    agentConversationOf: (kind: string | null | undefined, peer: string | null | undefined) =>
      kind === 'dm' && peer && mocks.declared.has(peer) ? peer : actual.agentConversationOf(kind, peer),
  }
})
vi.mock('@/lib/retiredAssistant', () => ({
  useRetiredAssistant: () => mocks.retiredId ? { state: 'value', value: { agentId: mocks.retiredId } } : { state: 'unknown' },
}))
vi.mock('@/store/chatContext', () => ({
  appendToDraft: (a: string, b: string) => a + b,
  useChatStoreReader: () => () => ({ drafts: {}, draftAttachments: {}, identitiesById: Object.fromEntries(contacts.map((each) => [each.id, each])), writeDraft: vi.fn(), setDraftAttachments: vi.fn(), setActiveChatId: vi.fn() }),
}))
vi.mock('@/platform/desktopIpc', () => ({ desktopIpc: () => undefined }))
vi.mock('@/session/renderer/lib/remote-sessions/session-directory', () => ({
  directoryDevices: () => [], liveDeviceSessions: () => [], directoryRows: () => [],
  useDirectoryDevices: () => [], useDeviceSessions: (select: (live: object) => unknown) => select({}),
}))
vi.mock('@renderer/app/screen-layout', () => ({ screenLayout: { forgetContent: mocks.forget } }))
vi.mock('@/lib/readableTopic', () => ({ readableTopic: {} }))
vi.mock('@/lib/replica', () => ({ useReplica: () => ({ state: 'idle' }), valueOf: () => undefined }))
vi.mock('@/lib/avatarIdentity', () => ({ useAvatarIdentity: () => null }))

import { useOwnedAgentConversationEntry } from '../../../apps/desktop/src/hooks/useOwnedAgentConversationEntry'
import { OwnedAgentChatBoundary } from '../../../apps/desktop/src/session/renderer/features/chats/owned-agent-chat-boundary'
import { oneListAgentRows, oneListShows, withoutAgentDm } from '../../../apps/desktop/src/lib/messages/sidebarOneList'
import { publishChatSummaries } from '../../../apps/desktop/src/lib/messages/chatSummariesBridge'

const owner = 'owner'
const contact = (id: string, type: 'agent' | 'human', owner_user_id: string | null) => ({ id, type, owner_user_id, display_name: id, avatar: null, bio: null })
const contacts = [contact('mine', 'agent', owner), contact('retired', 'agent', owner), contact('theirs', 'agent', 'someone'), contact('person', 'human', null)]
const row = (id: string, kind: 'dm' | 'group' | 'topic', peer: string | null) =>
  ({ id, kind, peer_user_id: peer, name: id, alias: null, peer_alias: null, first_unread: null, calls: 0, last_message_at: '2026-12-05T00:00:00Z' })
const chats = [row('dm-mine', 'dm', 'mine'), row('dm-retired', 'dm', 'retired'), row('dm-theirs', 'dm', 'theirs'),
  row('dm-person', 'dm', 'person'), row('group', 'group', null), row('topic', 'topic', null)]
const homes = { withRowSession: new Set(['mine', 'person']), onlyNested: new Set<string>(), inGroups: new Set<string>(), pinned: new Set<string>() }

let host: HTMLDivElement, root: Root
let open: ReturnType<typeof useOwnedAgentConversationEntry>
function Entry() {
  open = useOwnedAgentConversationEntry({ ownerId: owner, mobile: false, chats: () => chats as never, onOpen: () => undefined })
  return null
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.retiredId = 'retired'
  mocks.declared.clear()
  mocks.forget.mockClear()
  // The task is looked up after the decision; never answered here, so nothing opens past it.
  mocks.findSession.mockReturnValue(new Promise(() => undefined))
  publishChatSummaries(chats)
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  publishChatSummaries([])
  vi.unstubAllGlobals()
})

/** What each of the three paths makes of every chat: the agent row, the open, the restored block. */
async function readPaths() {
  await act(async () => root.render(<>
    <Entry />
    {chats.map(chat => <OwnedAgentChatBoundary key={chat.id} chatId={chat.id}><p data-chat={chat.id} /></OwnedAgentChatBoundary>)}
  </>))
  const sidebarAgents = new Set([...oneListAgentRows(chats as never, new Map(), {}).values()].map(agent => agent.chatId))
  return Object.fromEntries(chats.map(chat => [chat.id, {
    sidebar: sidebarAgents.has(chat.id),
    open: open(chat.id, chat.peer_user_id ?? undefined),
    restore: !host.querySelector(`[data-chat="${chat.id}"]`),
  }]))
}

it('the sidebar, an open and a restored block agree: only my own agent\'s DM is its conversation', async () => {
  const agent = { sidebar: true, open: true, restore: true }
  const im = { sidebar: false, open: false, restore: false }
  expect(await readPaths()).toEqual({
    'dm-mine': agent,
    // The retired assistant's DM is an archive read as a chat; someone else's agent and a person are IM.
    'dm-retired': im, 'dm-theirs': im, 'dm-person': im, group: im, topic: im,
  })
  // The block leaves the layout once its conversation is found, not before.
  expect(mocks.forget).not.toHaveBeenCalled()
})

it('all three ask the one rule: a chat it calls an agent\'s conversation is one on every path', async () => {
  mocks.declared.add('person')
  const paths = await readPaths()
  expect(paths['dm-person']).toEqual({ sidebar: true, open: true, restore: true })
})

it('before the entry knows my agents, the agent\'s conversation is one row, never two and never none', () => {
  // The entry is not installed yet (cold start): the DM is drawn as a chat row and its task row stays out.
  const tasks = [{ sessionId: 'task-mine', agentUserId: 'mine' }]
  expect(oneListShows(chats[0] as never, true, homes)).toBe(true)
  expect(withoutAgentDm(tasks, [{ kind: 'dm', peerUserId: 'mine' }])).toEqual([])
})
