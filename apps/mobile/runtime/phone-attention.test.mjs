import test from 'node:test'
import assert from 'node:assert/strict'
import { attentionEvents, recordAttention } from './phone-attention.mjs'

const DAY = 24 * 60 * 60 * 1000
const store = () => ({ state: { agents: { a: { agentUserId: 'a', sessionId: 's', displayName: 'Phone agent', agentStatusSeen: 0 } } } })

test('a bell meeting this phone first reads the last 7 days; one that holds a cursor reads everything after it', () => {
  const s = store()
  s.state.attention = [{ event_id: 'old', seq: 1, at: Date.now() - 8 * DAY, session_id: 's', status: 'error', detail: null, unseen: true }]
  s.state.attentionSeq = 1
  recordAttention(s, s.state.agents.a, 'needs_user', 'question')
  assert.deepEqual(s.state.attention.map(event => event.seq), [2], 'older than the keep window is dropped when the next is written')
  assert.deepEqual(attentionEvents(s, null).events.map(event => [event.seq, event.status, event.detail, event.title, event.agentUserId]),
    [[2, 'needs_user', 'question', 'Phone agent', 'a']])
  assert.deepEqual(attentionEvents(s, 0).events.map(event => event.seq), [2])
})

test('unseen is the agent\'s read bit when it happened; seq never repeats', () => {
  const s = store()
  recordAttention(s, s.state.agents.a, 'error', null)
  s.state.agents.a.agentStatusSeen = 1
  recordAttention(s, s.state.agents.a, 'error', null)
  assert.deepEqual(s.state.attention.map(event => [event.seq, event.unseen]), [[1, true], [2, false]])
})

test('pages of 200, the cursor at the last one given; a cursor beyond the log is an error', () => {
  const s = store()
  for (let i = 0; i < 201; i++) recordAttention(s, s.state.agents.a, 'error', null)
  const first = attentionEvents(s, null)
  assert.deepEqual([first.events.length, first.cursor, first.more], [200, 200, true])
  const rest = attentionEvents(s, first.cursor)
  assert.deepEqual([rest.events.map(event => event.seq), rest.cursor, rest.more], [[201], 201, false])
  assert.throws(() => attentionEvents(s, 202), /attention_cursor_ahead/)
})

test('a phone quiet past the keep window keeps counting: the old cursor still holds and the new failure comes unread', () => {
  const s = store()
  recordAttention(s, s.state.agents.a, 'error', null)
  recordAttention(s, s.state.agents.a, 'error', null)
  const cursor = attentionEvents(s, null).cursor
  for (const event of s.state.attention) event.at -= 8 * DAY
  recordAttention(s, s.state.agents.a, 'error', null)
  assert.deepEqual(s.state.attention.map(event => event.seq), [3], 'everything older was pruned, and the count went on')
  const page = attentionEvents(s, cursor)
  assert.deepEqual(page.events.map(event => [event.seq, event.unseen]), [[3, true]])
  assert.equal(page.cursor, 3)
})
