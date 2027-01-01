// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { personalConversationMenu } from '@renderer/lib/conversation-row-menu'
import { batchActions, partialCount, type SelectedConversation } from '@/components/chat/selection/batchActions'
import { useConversationSelection, type ConversationSelection } from '@/components/chat/selection/useConversationSelection'

const row = (id: string, over: Partial<SelectedConversation> = {}): SelectedConversation =>
  ({ id, unread: false, pinned: false, muted: false, canHide: true, agent: null, onMachine: false, ...over })
const agent = (id: string, over: Partial<SelectedConversation> = {}) => row(id, { agent: { id: `user-${id}`, name: id }, onMachine: true, ...over })

it('acts on the part of a mixed selection that takes each action, and counts it only when it is a part', () => {
  const rows = [row('person', { unread: true }), agent('writer'), row('group'), row('friend'), agent('analyst')]
  const actions = batchActions(rows)
  expect(actions.read).toEqual({ mark: 'read', ids: ['person'] })
  expect(actions.pin).toEqual({ pinned: true, ids: ['person', 'writer', 'group', 'friend', 'analyst'] })
  expect(actions.models.map((item) => item.id)).toEqual(['user-writer', 'user-analyst'])
  expect(actions.archive.map((item) => item.chatId)).toEqual(['writer', 'analyst'])
  expect([1, 5, 2, 0].map((applies) => partialCount(applies, 5))).toEqual([1, undefined, 2, undefined])
})

it('archives an agent of mine that is on no machine, and leaves its model alone', () => {
  const actions = batchActions([agent('loose', { onMachine: false })])
  expect(actions.archive.map((item) => item.chatId)).toEqual(['loose'])
  expect(actions.models).toEqual([])
})

it('changes the model of an agent without a DM but never sends its row key to a chat action', () => {
  const session = agent('group-agent:s', { sessionOnly: true, unread: true })
  const actions = batchActions([session, row('dm')])
  expect(actions.models).toEqual([session.agent])
  expect(actions.archive.map(a => a.id)).toEqual(['user-group-agent:s'])
  expect(actions.read).toEqual({ mark: 'unread', ids: ['dm'] })
  expect([actions.pin.ids, actions.notifications.ids, actions.hide]).toEqual([['dm'], ['dm'], ['dm']])
  expect(batchActions([{ ...session, agent: null }]).models).toEqual([])
})

it('offers the opposite once every selected row is already there', () => {
  const actions = batchActions([row('a', { pinned: true, muted: true }), row('b', { pinned: true, muted: true })])
  expect(actions.pin).toEqual({ pinned: false, ids: ['a', 'b'] })
  expect(actions.notifications).toEqual({ muted: false, ids: ['a', 'b'] })
  expect(actions.read).toEqual({ mark: 'unread', ids: ['a', 'b'] })
})

it('has nothing to act on with nothing selected', () => {
  const actions = batchActions([])
  expect([actions.read.ids, actions.pin.ids, actions.notifications.ids, actions.hide, actions.models, actions.archive].map((ids) => ids.length))
    .toEqual([0, 0, 0, 0, 0, 0])
  expect(actions.pin.pinned).toBe(true)
  expect(actions.notifications.muted).toBe(true)
})

it('puts 多选 last among a row’s own actions, only in a list that can select', () => {
  const state = { canHide: true, hasUnread: false }
  expect(personalConversationMenu({ ...state, canSelect: true }).map((item) => item.id))
    .toEqual(['pin', 'mark-unread', 'notifications', 'hide-chat', 'select'])
  expect(personalConversationMenu(state).map((item) => item.id)).not.toContain('select')
})

it('selects from the row it was entered on, takes every listed row, and drops rows that leave the list', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let selection!: ConversationSelection
  function Probe({ ids }: { ids: string[] }) { selection = useConversationSelection(ids); return null }
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  const show = (ids: string[]) => act(async () => root.render(<Probe ids={ids} />))

  await show(['a', 'b', 'c'])
  expect(selection.active).toBe(false)
  await act(async () => selection.enter('b'))
  expect([selection.active, selection.selected]).toEqual([true, ['b']])
  await act(async () => selection.toggle('a'))
  await act(async () => selection.toggle('b'))
  expect(selection.selected).toEqual(['a'])
  await act(async () => selection.selectAll())
  expect(selection.selected).toEqual(['a', 'b', 'c'])
  await show(['a', 'c'])
  expect(selection.selected).toEqual(['a', 'c'])
  await show(['a', 'b', 'c'])
  expect(selection.selected).toEqual(['a', 'c'])
  await act(async () => selection.exit())
  expect([selection.active, selection.selected]).toEqual([false, []])
  await act(async () => root.unmount())
})
