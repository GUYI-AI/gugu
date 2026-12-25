import test from 'node:test'
import assert from 'node:assert/strict'
import { createRefusedCallGuard, REFUSED_CALL_LIMIT } from './phone-tool-loop.mjs'

const refused = { content: [{ type: 'text', text: 'message_send: sticker_name sends one saved sticker by itself' }] }
const call = (guard, id, args, isError = true) => {
  guard({ type: 'tool_execution_start', toolCallId: id, toolName: 'message_send', args })
  guard({ type: 'tool_execution_end', toolCallId: id, toolName: 'message_send', result: isError ? refused : { content: [] }, isError })
}

test('the third identical refused call stops the turn once, with the refusal', () => {
  const reasons = [], guard = createRefusedCallGuard((reason) => reasons.push(reason))
  const args = { chat_id: '254690', text: '在', sticker_name: 'x', reuse_sticker_from: 'x' }
  for (let i = 1; i < REFUSED_CALL_LIMIT; i++) call(guard, `c${i}`, args)
  assert.deepEqual(reasons, [])
  call(guard, 'c3', { ...args })
  call(guard, 'c4', args)
  assert.equal(reasons.length, 1)
  assert.match(reasons[0], /message_send was refused 3 times in a row with the same arguments/)
  assert.match(reasons[0], /sticker_name sends one saved sticker by itself/)
})

test('a changed call, or a call that succeeds, starts the count again', () => {
  const reasons = [], guard = createRefusedCallGuard((reason) => reasons.push(reason))
  call(guard, 'a1', { text: 'a' }); call(guard, 'a2', { text: 'a' }); call(guard, 'b1', { text: 'b' })
  call(guard, 'b2', { text: 'b' }); call(guard, 'ok', { text: 'b' }, false); call(guard, 'b3', { text: 'b' }); call(guard, 'b4', { text: 'b' })
  assert.deepEqual(reasons, [])
})

test('repeated calls that succeed are never stopped', () => {
  const reasons = [], guard = createRefusedCallGuard((reason) => reasons.push(reason))
  for (let i = 0; i < 10; i++) call(guard, `ok${i}`, { text: 'poll' }, false)
  assert.deepEqual(reasons, [])
})
