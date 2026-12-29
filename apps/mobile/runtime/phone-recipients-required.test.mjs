import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deliverPhoneOutbox } from './phone-agent-tools.mjs'

const words = 'Name the members you need a response from in to_user_ids; to just inform without waking anyone, pass [].'

test('a phone message that names no one is refused in the database\'s words once, and never sent again in the background', async () => {
  let calls = 0
  const cloud = { rpc: async () => {
    calls++
    // As phone-agent-cloud throws a database refusal: its prefix for the log, the hint and the words kept as they are.
    throw Object.assign(new Error(`send_message_idempotent: ${words}`, { cause: { code: '22023' } }), { hint: 'recipients_required', dbMessage: words })
  } }
  const message = { id: 'm-1', chatId: 'c-1', agentUserId: 'a-1', toUserIds: null, content: 'done', replyToMessageId: null, isWhisper: false, status: 'pending' }
  let saved = 0
  const store = { state: { outbox: { 'm-1': message } }, save: async () => { saved++ } }

  await assert.rejects(deliverPhoneOutbox(cloud, store, 'm-1'), (error) => error.message === words)
  assert.equal(message.status, 'refused')
  assert.equal(saved, 1)
  // The background replay delivers pending entries only; asked again, it answers the same words without writing.
  await assert.rejects(deliverPhoneOutbox(cloud, store, 'm-1'), (error) => error.message === words)
  assert.equal(calls, 1)
})

test('any other send failure stays pending, as it was', async () => {
  const cloud = { rpc: async () => { throw new Error('send_message_idempotent: fetch failed') } }
  const message = { id: 'm-2', chatId: 'c-1', agentUserId: 'a-1', toUserIds: null, content: 'done', replyToMessageId: null, isWhisper: false, status: 'pending' }
  const store = { state: { outbox: { 'm-2': message } }, save: async () => {} }
  await assert.rejects(deliverPhoneOutbox(cloud, store, 'm-2'), /fetch failed/)
  assert.equal(message.status, 'pending')
})
