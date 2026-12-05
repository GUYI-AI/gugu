// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { agentTaskHomes, oneListShows, withoutAgentDm, sidebarPinnedRows } from '@/lib/sidebarOneList'
import { installOwnedAgentEntry } from '@/lib/ownedAgentConversation'

let uninstall = () => {}
afterEach(() => uninstall())

const session = (conversationId: string, agentId: string, parentConversationId?: string) =>
  ({ conversationId, projectId: 'p', agent: { userId: agentId }, parentConversationId }) as never
const rows = (sessions: never[]) =>
  agentTaskHomes([{ sessions }])

describe('agent rows', () => {
  it('places a fork under its listed parent or on its own row if the parent is missing', () => {
    const fork = session('fork', 'agent-f', 'parent')
    const parent = session('parent', 'agent-p')
    expect(rows([parent, fork]).onlyForks.has('agent-f')).toBe(true)
    expect(rows([fork]).withTopLevelSession.has('agent-f')).toBe(true)
  })

  it('uses the DM for a pin even when hidden, and the session row only when there is no DM', () => {
    const pins = [{ agentUserId: 'with-dm' }, { agentUserId: 'no-dm' }]
    const chats = [{ kind: 'dm' as const, peer_user_id: 'with-dm' }]
    expect(sidebarPinnedRows(chats, pins, null).map(({ pin }) => pin.agentUserId)).toEqual(['with-dm'])
    expect(withoutAgentDm(pins, chats.map(({ kind, peer_user_id }) => ({ kind, peerUserId: peer_user_id })))).toEqual([pins[1]])
    expect(sidebarPinnedRows(chats, pins, () => false)).toEqual([])
  })

  it('keeps a standalone task as its own row until its agent\'s DM reaches the chat list, never a frame without it', () => {
    const tasks = [{ sessionId: 'no-agent', agentUserId: null }, { sessionId: 'bound', agentUserId: 'new-agent' }]
    expect(withoutAgentDm(tasks, [])).toEqual(tasks)
    expect(withoutAgentDm(tasks, [{ kind: 'dm', peerUserId: 'new-agent' }])).toEqual([tasks[0]])
    expect(withoutAgentDm(tasks, [{ kind: 'group', peerUserId: null }])).toEqual(tasks)
  })

  it('one rule for every list (desktop sidebar, phone Messages, web): an agent of mine that lives in a group is no row', () => {
    const homes = { withTopLevelSession: new Set(['standalone']), onlyForks: new Set<string>(),
      inGroups: new Set(['in-group', 'pinned']), pinned: new Set(['pinned']) }
    uninstall = installOwnedAgentEntry({ open: () => false, owns: (id) => id !== 'person' })
    const dm = (peer: string) => ({ kind: 'dm' as const, peer_user_id: peer })
    expect(oneListShows(dm('in-group'), true, homes), 'it is reached from its group').toBe(false)
    expect(oneListShows(dm('pinned'), true, homes), 'pinned to the sidebar keeps its row').toBe(true)
    expect(oneListShows(dm('standalone'), false, homes), 'a standalone agent with a task is a row before its DM has a message').toBe(true)
    expect(oneListShows(dm('person'), true, homes)).toBe(true)
    expect(oneListShows(dm('person'), false, homes), 'an empty DM with a person is not a row yet').toBe(false)
    expect(oneListShows({ kind: 'topic', peer_user_id: null }, true, homes)).toBe(false)
  })
})
