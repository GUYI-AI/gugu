import { matchesSidebarFilters } from '../../../apps/desktop/src/lib/sidebarOneList'
import { describe, expect, it } from 'vitest'
import { nextChatId } from '../../../apps/desktop/src/components/chat-list-keyboard-nav'
import { chatLineCalls, chatLineIsUnread, chatLinesWithExplicitCalls } from '../../../apps/desktop/src/lib/chatLineUnread'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { unread } from '../../support/testHarness'

describe('visible conversation order', () => {
  const ids = ['first', 'read', 'middle', 'last']
  const accepts = (id: string) => id === 'first' || id === 'last'
  it('skips the selected row and read rows in either direction', () => {
    expect(nextChatId(ids, 'first', 1, accepts)).toBe('last')
    expect(nextChatId(ids, 'last', -1, accepts)).toBe('first')
  })
  it('starts at the appropriate end for an absent selection and never wraps', () => {
    expect(nextChatId(ids, null, 1, accepts)).toBe('first')
    expect(nextChatId(ids, 'hidden', -1, accepts)).toBe('last')
    expect(nextChatId(ids, 'last', 1, accepts)).toBeNull()
    expect(nextChatId(ids, 'first', -1, accepts)).toBeNull()
    expect(nextChatId(ids, null, 1, () => false)).toBeNull()
    expect(nextChatId([], null, -1)).toBeNull()
  })
})

describe('unread conversation rows', () => {
  const row: ChatItem = {
    id: 'group', kind: 'group', status: 'active', name: 'Group', created_at: '2026-01-01T00:00:00Z',
    last_message_at: null, last_message_preview: null, ...unread(0), pinned_message_id: null,
    last_read_seq: 0, next_message_seq: 1, notification_level: 'all', is_muted: true,
  }
  it('includes ordinary unread news even in a muted conversation', () => {
    expect(chatLineIsUnread(row, 0)).toBe(false)
    expect(chatLineIsUnread({ ...row, ...unread(2) }, 0)).toBe(true)
  })
  it('uses explicit unread calls on their source row without treating ordinary DMs as mentions', () => {
    const dm = { ...row, id: 'dm', kind: 'dm' as const, ...unread(2), calls: 2, first_call: null }
    const topic = { ...row, id: 'topic', kind: 'topic' as const, source_chat_id: row.id, ...unread(2), first_call: { message_id: 'mention', seq: 2 } }
    expect([...chatLinesWithExplicitCalls([row, dm, topic])]).toEqual([row.id])
    expect(chatLinesWithExplicitCalls([row, { ...topic, hidden: true }]).size).toBe(0)
  })
  it('counts a topic call on its source row, while unaddressed topic news stays in the topic', () => {
    const topic: ChatItem = { ...row, id: 'topic', kind: 'topic', source_chat_id: row.id, ...unread(2) }
    for (const addressed of [0, 1]) {
      Object.assign(topic, unread(2, addressed))
      const calls = chatLineCalls([row, topic]).get(row.id) ?? 0
      expect(chatLineIsUnread(row, calls)).toBe(addressed > 0)
    }
  })
})


describe('sidebar filter groups', () => {
  it('requires membership by identity or room even when type and status match', () => {
    const members = new Set(['person:editor', 'chat:room'])
    expect(matchesSidebarFilters([members, 'agent', 'unread'], 'agent', false, true, 'editor')).toBe(true)
    expect(matchesSidebarFilters([members, 'group'], 'group', false, true, 'editor')).toBe(false)
    expect(matchesSidebarFilters([members, 'mentions'], 'group', true, false, 'room')).toBe(true)
    expect(matchesSidebarFilters([members], 'human', true, true, 'room')).toBe(false)
    expect(matchesSidebarFilters([members], 'agent', true, true, null)).toBe(false)
    expect(matchesSidebarFilters([new Set<string>()], 'group', true, true, 'room')).toBe(false)
  })

  it('matches any option within each group and requires a match across groups', () => {
    expect(matchesSidebarFilters([], 'human', false, false)).toBe(true)
    expect(matchesSidebarFilters(['unread'], 'human', false, true)).toBe(true)
    expect(matchesSidebarFilters(['group', 'agent'], 'agent', false, false)).toBe(true)
    expect(matchesSidebarFilters(['group', 'unread'], 'group', false, true)).toBe(true)
    expect(matchesSidebarFilters(['group', 'unread'], 'group', false, false)).toBe(false)
    expect(matchesSidebarFilters(['group', 'unread'], 'human', false, true)).toBe(false)
    expect(matchesSidebarFilters(['group', 'mentions', 'unread'], 'group', false, true)).toBe(true)
    expect(matchesSidebarFilters(['agent', 'mentions'], 'agent', false, false)).toBe(false)
  })
})
