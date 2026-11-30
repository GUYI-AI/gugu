import { expect, it } from 'vitest'
import { livingActivity } from '../../../../apps/desktop/src/lib/sidebarOneList'

// A conversation row's time includes what lives under it: its topics and my agents living in it (the task page's reading
// of each inner column). A message in a topic or a turn with such an agent moves the group's row; nothing else does.
const chat = (id: string, kind: 'group' | 'topic' | 'dm', at: string | null, source: string | null = null) =>
  ({ id, kind, source_chat_id: source, last_message_at: at, created_at: '2026-11-01T00:00:00.000Z' })

it('lifts a source line by its newest topic and a group by its agents, whichever is newer', () => {
  const chats = [
    chat('group', 'group', '2026-11-28T00:00:00.000Z'),
    chat('old-topic', 'topic', '2026-11-27T00:00:00.000Z', 'group'),
    chat('topic', 'topic', '2026-11-29T00:00:00.000Z', 'group'),
    chat('quiet-topic', 'topic', null, 'project-group'),
    chat('dm', 'dm', '2026-11-30T00:00:00.000Z'),
  ]
  const agents = { 'project-group': Date.parse('2026-11-30T08:00:00.000Z'), other: Date.parse('2026-11-20T00:00:00.000Z') }
  const newest = livingActivity(chats, agents)
  expect(newest.get('group')).toBe(Date.parse('2026-11-29T00:00:00.000Z'))
  expect(newest.get('project-group')).toBe(Date.parse('2026-11-30T08:00:00.000Z'))
  expect(newest.get('other')).toBe(Date.parse('2026-11-20T00:00:00.000Z'))
  expect([...newest.keys()].sort()).toEqual(['group', 'other', 'project-group'])
  // An agent turn newer than every topic wins over them.
  expect(livingActivity(chats, { group: Date.parse('2026-11-30T09:00:00.000Z') }).get('group')).toBe(Date.parse('2026-11-30T09:00:00.000Z'))
})
