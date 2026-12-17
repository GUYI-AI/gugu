import test from 'node:test'
import assert from 'node:assert/strict'
import { attentionEvents, enterAttention } from './phone-attention.mjs'

const DAY = 24 * 60 * 60 * 1000
const store = () => ({ state: { agents: { a: { agentUserId: 'a', sessionId: 's', displayName: 'Phone agent', agentStatusSeen: 0 } } } })

test('a bell meeting this phone first reads the last 7 days; one that holds a cursor reads everything after it', () => {
  const s = store()
  s.state.attention = [{ event_id: 'old', seq: 1, at: Date.now() - 8 * DAY, session_id: 's', status: 'error', detail: null, unseen: true }]
  s.state.attentionSeq = 1
  enterAttention(s.state, s.state.agents.a, 'needs_user')
  assert.deepEqual(s.state.attention.map(event => event.seq), [2], 'older than the keep window is dropped when the next is written')
  assert.deepEqual(attentionEvents(s, null).events.map(event => [event.seq, event.status, event.detail, event.title, event.agentUserId]),
    [[2, 'needs_user', 'question', 'Phone agent', 'a']])
  assert.deepEqual(attentionEvents(s, 0).events.map(event => event.seq), [2])
})

test('a seen agent that fails again is unread again, with its own row; seq never repeats', () => {
  const s = store()
  enterAttention(s.state, s.state.agents.a, 'error')
  s.state.agents.a.agentStatusSeen = 1
  enterAttention(s.state, s.state.agents.a, 'error')
  assert.deepEqual([s.state.agents.a.status, s.state.agents.a.agentStatusSeen], ['error', 0])
  assert.deepEqual(s.state.attention.map(event => [event.seq, event.unseen]), [[1, true], [2, true]])
})

test('pages of 200, the cursor at the last one given; a cursor beyond the log is an error', () => {
  const s = store()
  for (let i = 0; i < 201; i++) enterAttention(s.state, s.state.agents.a, 'error')
  const first = attentionEvents(s, null)
  assert.deepEqual([first.events.length, first.cursor, first.more], [200, 200, true])
  const rest = attentionEvents(s, first.cursor)
  assert.deepEqual([rest.events.map(event => event.seq), rest.cursor, rest.more], [[201], 201, false])
  assert.throws(() => attentionEvents(s, 202), /attention_cursor_ahead/)
})

test('a phone quiet past the keep window keeps counting: the old cursor still holds and the new failure comes unread', () => {
  const s = store()
  enterAttention(s.state, s.state.agents.a, 'error')
  enterAttention(s.state, s.state.agents.a, 'error')
  const cursor = attentionEvents(s, null).cursor
  for (const event of s.state.attention) event.at -= 8 * DAY
  enterAttention(s.state, s.state.agents.a, 'error')
  assert.deepEqual(s.state.attention.map(event => event.seq), [3], 'everything older was pruned, and the count went on')
  const page = attentionEvents(s, cursor)
  assert.deepEqual(page.events.map(event => [event.seq, event.unseen]), [[3, true]])
  assert.equal(page.cursor, 3)
})
