// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentTaskHomes, oneListShows, sidebarTaskLines, withoutAgentDm, sidebarPinnedRows } from '@/lib/sidebarOneList'
import { compareChatsByActivityDesc, createOptimisticDmChat, isChatListed } from '@gugu/core/shared/ui/chatModels'
import { installOwnedAgentEntry } from '@/lib/ownedAgentConversation'

let uninstall = () => {}
afterEach(() => uninstall())

const session = (conversationId: string, agentId: string, parentConversationId?: string, bornInChatId?: string | null) =>
  ({ conversationId, projectId: 'p', agent: { userId: agentId }, parentConversationId, bornInChatId })
type Task = ReturnType<typeof session>
const rows = (sessions: Task[]) =>
  agentTaskHomes([{ sessions }])

describe('agent rows', () => {
  it('places a fork under its listed parent or on its own row if the parent is missing', () => {
    const fork = session('fork', 'agent-f', 'parent')
    const parent = session('parent', 'agent-p')
    expect(rows([parent, fork]).onlyNested.has('agent-f')).toBe(true)
    expect(rows([fork]).withRowSession.has('agent-f')).toBe(true)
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
    const homes = { withRowSession: new Set(['standalone']), onlyNested: new Set<string>(),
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

describe('private conversations with legacy children created outside a group', () => {
  const root = session('root', 'parent', undefined, null)
  const child = session('child', 'assistant', 'root', null)
  const grandchild = session('leaf', 'helper', 'child', null)
  beforeEach(() => { uninstall = installOwnedAgentEntry({ open: () => false, owns: () => true }) })
  const shown = (peer: string, machines: Task[][], listed = false) => {
    const homes = agentTaskHomes(machines.map(sessions => ({ sessions })))
    return oneListShows({ kind: 'dm', peer_user_id: peer }, listed, {
      ...homes, inGroups: new Set(), pinned: new Set(),
    })
  }

  it('keeps the DM opened from Contacts when its parent arrives and after switching away', () => {
    expect(shown('assistant', [[child]], true)).toBe(true)
    expect(shown('assistant', [[child], [root]], true)).toBe(true)
    expect(shown('assistant', [[root, child]])).toBe(true)
  })

  it('keeps grandchildren reachable across devices and after the root is archived', () => {
    expect(shown('helper', [[grandchild], [child, root]])).toBe(true)
    expect(shown('helper', [[grandchild, child]])).toBe(true)
    expect(shown('assistant', [[child]])).toBe(true)
  })

  it('follows the current parent on reparenting and leaves group trees nested', () => {
    const group = session('group', 'host', undefined, 'chat')
    const moved = session('child', 'assistant', 'group', null)
    expect(shown('helper', [[root, group, child, grandchild]])).toBe(true)
    expect(shown('helper', [[root, group, moved, grandchild]], true)).toBe(false)
    expect(shown('assistant', [[root, session('child', 'assistant', 'root', 'chat')]], true)).toBe(false)
  })

  it('does not infer no group from an old host or a parent cycle', () => {
    expect(shown('assistant', [[session('root', 'parent'), child]], true)).toBe(false)
    expect(shown('assistant', [[session('root', 'parent', 'child', null), child]], true)).toBe(false)
  })
})

describe('empty direct conversations in the desktop and phone one list', () => {
  const human = { type: 'human' as const }
  const agent = { type: 'agent' as const }
  const dm = { ...createOptimisticDmChat('new-human-dm', 'peer'), created_at: '2026-12-11T09:00:00Z' }
  const homes = { withRowSession: new Set<string>(), onlyNested: new Set<string>(), inGroups: new Set<string>(), pinned: new Set<string>() }
  const shown = (peer?: typeof human | typeof agent) => oneListShows(dm, isChatListed(dm, { identitiesById: { peer } }), homes)

  it('shows a known human, but never guesses while an empty DM peer is unknown', () => {
    expect(shown()).toBe(false)
    expect(shown(agent)).toBe(false)
    expect(shown(human)).toBe(true)
    expect(isChatListed({ ...dm, status: 'archived' }, { identitiesById: { peer: human } })).toBe(false)
    expect(isChatListed(dm, { identitiesById: { peer: { ...human, removed_at: '2026-12-11T08:00:00Z' } } })).toBe(false)
  })

  it('places an empty human DM by creation time and keeps its row when the first message lands', () => {
    const order = (last_message_at: string | null) => [
      { ...dm, id: 'later', created_at: '2026-12-11T10:00:00Z' },
      { ...dm, last_message_at },
      { ...dm, id: 'earlier', created_at: '2026-12-11T08:00:00Z' },
    ].filter(chat => isChatListed(chat, { identitiesById: { peer: human } })).sort(compareChatsByActivityDesc).map(chat => chat.id)
    expect(order(null)).toEqual(['later', dm.id, 'earlier'])
    expect(order('2026-12-11T09:01:00Z')).toEqual(order(null))
  })
})

// gugu-dev#2304 — where a just-created agent's row goes in the chat list. The list hands it the rows that are not
// pinned, in its own order (newest first); the row must land where the agent's conversation will, so it never moves.
describe('a task without a conversation among the conversations', () => {
  const chat = (id: string, at: string): { id: string; at: number; join?: { pos: 'first' | 'middle' | 'last'; onScreen: boolean } } => ({ id, at: Date.parse(at) })
  const activityOf = (row: { at: number }) => row.at
  const order = (lines: ReturnType<typeof sidebarTaskLines<{ sessionId: string; time: number }, { id: string; at: number; join?: { pos: 'first' | 'middle' | 'last'; onScreen: boolean } }>>) =>
    lines.map((line) => line.task ? `task:${line.task.sessionId}` : line.chat.id)

  it('is placed by its time, as its conversation will be placed by its activity', () => {
    const chats = [chat('newest', '2026-12-05T10:00:00.000Z'), chat('older', '2026-12-05T08:00:00.000Z')]
    const tasks = [{ sessionId: 'just-created', time: Date.parse('2026-12-05T09:00:00.000Z') }]
    expect(order(sidebarTaskLines(tasks, chats, activityOf))).toEqual(['newest', 'task:just-created', 'older'])
  })

  // The rows the list hands over never include its pinned ones, so the first place here is the one under them.
  it('newer than every row it is given, it takes the first place: under the pinned conversations, above the rest', () => {
    const chats = [chat('newest', '2026-12-05T10:00:00.000Z'), chat('older', '2026-12-05T08:00:00.000Z')]
    const tasks = [{ sessionId: 'just-created', time: Date.parse('2026-12-05T10:00:05.000Z') }]
    expect(order(sidebarTaskLines(tasks, chats, activityOf))).toEqual(['task:just-created', 'newest', 'older'])
  })

  it('several keep their own order, and the conversations keep theirs when a time is shared', () => {
    const at = '2026-12-05T10:00:00.000Z'
    const chats = [chat('first', at), chat('second', at)]
    const tasks = [{ sessionId: 'a', time: Date.parse('2026-12-05T10:00:02.000Z') }, { sessionId: 'b', time: Date.parse('2026-12-05T10:00:01.000Z') }]
    expect(order(sidebarTaskLines(tasks, chats, activityOf))).toEqual(['task:a', 'task:b', 'first', 'second'])
  })

  it('none to place leaves the conversations exactly as they came', () => {
    const chats = [chat('a', '2026-12-05T10:00:00.000Z'), chat('b', '2026-12-05T09:00:00.000Z')]
    expect(order(sidebarTaskLines([], chats, activityOf))).toEqual(['a', 'b'])
  })

  it('the conversations keep the order given, even when it is not by time', () => {
    const chats = [chat('held-first', '2026-12-05T10:00:00.000Z'), chat('just-spoke', '2026-12-05T12:00:00.000Z')]
    const tasks = [{ sessionId: 't', time: Date.parse('2026-12-05T11:00:00.000Z') }]
    expect(order(sidebarTaskLines(tasks, chats, activityOf))).toEqual(['task:t', 'held-first', 'just-spoke'])
  })

  it('rows joined into one box count as one, at its newest: a task never goes into it', () => {
    const box = [
      { ...chat('a', '2026-12-05T08:00:00.000Z'), join: { pos: 'first' as const, onScreen: true } },
      { ...chat('b', '2026-12-05T12:00:00.000Z'), join: { pos: 'last' as const, onScreen: true } },
    ]
    const tasks = [{ sessionId: 'between', time: Date.parse('2026-12-05T10:00:00.000Z') }]
    expect(order(sidebarTaskLines(tasks, [...box, chat('c', '2026-12-05T07:00:00.000Z')], activityOf))).toEqual(['a', 'b', 'task:between', 'c'])
  })
})
