import { test } from 'node:test'
import assert from 'node:assert/strict'
import { phoneLifeView, phoneWaits } from './phone-life-view.mjs'

const row = (messageId, sessionId = 'mine', extra = {}) => ({ sessionId, messageId, text: messageId, from: 'owner', sentAt: 1, ...extra })
const waits = input => phoneWaits({ sessionId: 'mine', queued: [], ...input })

test('the person\'s message waits when something goes before it, decided as the host takes it', () => {
  assert.equal(waits({}), false)
  // Another agent's turn holds the phone's one slot, or its own does.
  assert.equal(waits({ running: 'other' }), true)
  assert.equal(waits({ running: 'mine' }), true)
  // Behind what this session holds, or what another agent still has to start.
  assert.equal(waits({ queued: [{ sessionId: 'mine', held: true }] }), true)
  assert.equal(waits({ queued: [{ sessionId: 'other' }] }), true)
  // What another agent's person holds or edits does not start, so nothing waits behind it.
  assert.equal(waits({ queued: [{ sessionId: 'other', held: true }, { sessionId: 'other', queueEdit: {} }] }), false)
  // An insert stops its own turn; it cannot stop another agent's.
  assert.equal(waits({ running: 'mine', steer: true }), false)
  assert.equal(waits({ running: 'other', steer: true }), true)
})

test('the queue above the composer lists what was taken waiting or is held, and no delivery', () => {
  const rows = [row('sent', 'mine', { waits: true }), row('going'), row('held', 'mine', { held: true }),
    row('mail', 'mine', { from: 'chat' }), row('theirs', 'other', { waits: true })]
  assert.deepEqual(phoneLifeView({ sessionId: 'mine', rows }).queue.map(prompt => prompt.id), ['sent', 'held'])
})

test('the view is the session\'s own rows in the order they go, newer than the one before', () => {
  const rows = [row('theirs', 'other'), row('mail', 'mine', { from: 'chat' }), row('held', 'mine', { held: true })]
  const first = phoneLifeView({ sessionId: 'mine', rows }).view, second = phoneLifeView({ sessionId: 'mine', rows }).view
  assert.deepEqual(first.pending.items.map(item => [item.messageId, item.kind, item.held === true]), [['mail', 'inbox-batch', false], ['held', 'ordinary', true]])
  assert.deepEqual([first.kind, first.hold, first.pending.count], ['ready', 'user-stop', 2])
  assert.ok(second.version > first.version)
})
