import { describe, expect, it } from 'vitest'
import type { ChatSummary } from '../../../apps/desktop/src/lib/messages/chatSummariesBridge'
import { pickSections, type PickItem, type PickSection } from '../../../apps/desktop/src/lib/pick/pickSections'
import { conversationItems, conversationSections } from '../../../apps/desktop/src/lib/pick/sources'

const item = (id: string, over: Partial<PickItem> = {}): PickItem => ({ id, name: id, face: () => null, ...over })
const drawn = (sections: readonly PickSection<PickItem>[], query = '', expanded: string[] = []) =>
  pickSections(sections, query, new Set(expanded)).map((s) => [s.id, s.rows.map((r) => (r.topics.length ? [r.item.id, r.topics.map((t) => t.id), r.more] : r.item.id)), s.more])

describe('pickSections', () => {
  it('draws one thing once, in the first section that has it; two tasks of one agent are two things', () => {
    const tasks = [item('task:1', { sameAs: 'bot' }), item('task:2', { sameAs: 'bot' })]
    expect(drawn([{ id: 'tasks', items: tasks }, { id: 'chats', items: [item('dm', { sameAs: 'bot' }), item('g')] }, { id: 'people', items: [item('bot', { sameAs: 'bot' }), item('lin')] }]))
      .toEqual([['tasks', ['task:1', 'task:2'], 0], ['chats', ['g'], 0], ['people', ['lin'], 0]])
  })
  it('a search keeps what matches by any name, best first (whole, start, inside, pinyin); a section with none is gone', () => {
    const items = [item('a', { name: '新设计组' }), item('b', { name: '设计评审' }), item('c', { name: '设计' }), item('d', { name: 'Lin', also: ['设计师'] }), item('e', { name: 'Other' })]
    expect(drawn([{ id: 'chats', items }, { id: 'people', items: [item('x')] }], '设计')).toEqual([['chats', ['c', 'b', 'd', 'a'], 0]])
    expect(drawn([{ id: 'chats', items }], 'sheji')).toEqual([['chats', ['a', 'b', 'c', 'd'], 0]])
  })
  it('what its own source found is neither matched again nor reordered', () => {
    expect(drawn([{ id: 'tasks', recalled: true, items: [item('by-branch'), item('fix')] }], 'fix')).toEqual([['tasks', ['by-branch', 'fix'], 0]])
  })
  it('shows so many rows and says how many more, until opened', () => {
    const section = { id: 'chats', items: ['a', 'b', 'c'].map((id) => item(id)), show: 2 }
    expect(drawn([section])).toEqual([['chats', ['a', 'b'], 1]])
    expect(drawn([section], '', ['chats'])).toEqual([['chats', ['a', 'b', 'c'], 0]])
  })
  it('a topic stands under its group, three and every unread one before 「更多话题」; without its group in the pick, on its own', () => {
    const topics = ['t1', 't2', 't3', 't4', 't5'].map((id) => item(id, { parentId: 'g', unread: id === 't5' }))
    expect(drawn([{ id: 'chats', items: [item('g'), ...topics] }])).toEqual([['chats', [['g', ['t1', 't2', 't3', 't5'], 1]], 0]])
    expect(drawn([{ id: 'chats', items: [item('g'), ...topics] }], '', ['g'])).toEqual([['chats', [['g', ['t1', 't2', 't3', 't4', 't5'], 0]], 0]])
    expect(drawn([{ id: 'chats', items: [item('other'), topics[0]!] }])).toEqual([['chats', ['other', 't1'], 0]])
  })
})

describe('conversation sections', () => {
  const summary = (over: Partial<ChatSummary>): ChatSummary => ({ firstUnread: null, calls: 0, hasMessages: true, name: null, kind: 'group', lastMessagePreview: null, sourceChatId: null,
    memberUserIds: [], avatar: null, notificationLevel: 'all', activityAt: null, ...over })
  const topic = (name: string, day: number, over: Partial<ChatSummary> = {}) => summary({ kind: 'topic', name, sourceChatId: 'g', activityAt: `2026-12-0${day}T00:00:00Z`, ...over })
  const items = conversationItems([
    ['old', summary({ name: 'Old', activityAt: '2026-11-01T00:00:00Z' })], ['g', summary({ name: 'Design', activityAt: '2026-12-01T00:00:00Z' })],
    ['pin', summary({ name: 'Pinned', activityAt: '2026-01-01T00:00:00Z', pinned: true })],
    ['t1', topic('Icons', 1)], ['t2', topic('Design review', 2)], ['t3', topic('Colors', 3)], ['t4', topic('Fonts', 4, { pinned: true })],
    ['orphan', topic('Lost', 1, { sourceChatId: 'gone' })],
  ], () => () => null)
  const translate = ((key: string) => key) as never
  const sections = (here: boolean, query = '') => pickSections(conversationSections(items, here ? { id: 'g', name: 'Design' } : null, query !== '', translate), query)
  const ids = (here: boolean, query = '') => sections(here, query).map((s) => [s.id, s.rows.map((r) => r.item.id)])

  it('pinned first, then the latest; the topics of the group one is in on top, not again under it', () => {
    expect(ids(false)).toEqual([['chats', ['pin', 'g', 'orphan', 'old']]])
    expect(ids(true)).toEqual([['here', ['t4', 't3', 't2']], ['chats', ['pin', 'g', 'orphan', 'old']]])
    expect(sections(true)[0]!.more).toBe(1)
    expect(sections(true)[1]!.rows.every((row) => row.topics.length === 0)).toBe(true)
  })
  it('a search lists topics apart from conversations, each naming its group; those of the group one is in need no name', () => {
    expect(ids(false, 'design')).toEqual([['chats', ['g']], ['topics', ['t2']]])
    expect(sections(false, 'design')[1]!.rows[0]!.item.hint).toBe('Design')
    expect(ids(true, 'design')).toEqual([['here', ['t2']], ['chats', ['g']]])
    expect(sections(true, 'design')[0]!.rows[0]!.item.hint).toBeUndefined()
    expect(ids(false, 'lost')).toEqual([['topics', ['orphan']]])
  })
})
