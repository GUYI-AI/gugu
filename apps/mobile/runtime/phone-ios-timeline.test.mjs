import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readNativeTimeline } from './ios/timeline.mjs'

const input = () => ({ key: randomUUID(), sessionId: randomUUID(), method: 'snapshot', trim: false, jobs: [] })
const job = (status = 'interrupted') => ({ context: { jobId: randomUUID() }, clientMessageId: randomUUID(), status, prompt: 'Check the result', events: [] })

test('native interrupted admission remains visible without fabricating a model reply or executing work', async () => {
  const args = input(), original = job()
  args.interruptedInputs = [{ id: original.context.jobId, prompt: original.prompt, clientMessageId: original.clientMessageId, status: 'interrupted' }]
  const result = await readNativeTimeline(args)
  assert.equal(result.turns.length, 1)
  assert.deepEqual(result.turns[0].outcome, { kind: 'error', reason: 'process_closed', phoneInterruption: { jobId: original.context.jobId, retryable: true } })
  assert.equal(result.turns[0].items.filter(item => item.kind === 'message' && item.role === 'assistant').length, 0)
  assert.match(JSON.stringify(result), new RegExp(original.clientMessageId))
  assert.deepEqual(await readNativeTimeline(args), result)
})

test('actual Pi events and terminal text are retained while interruption and retry receipts invalidate old cursors', async () => {
  const args = input(), original = job('done')
  original.events = [
    { type: 'message_end', message: { role: 'user', content: original.prompt, timestamp: 1 } },
    { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Actual partial answer' }], stopReason: 'stop', timestamp: 2 } },
  ]
  args.jobs = [original]
  const before = await readNativeTimeline(args)
  assert.equal(before.turns[0].outcome.kind, 'done')
  original.status = 'interrupted'
  const changed = await readNativeTimeline({ ...args, method: 'after', cursor: before.cursor })
  assert.equal(changed.ok, false)
  assert.equal(changed.snapshot.turns[0].outcome.phoneInterruption.retryable, true)
  assert.match(JSON.stringify(changed), /Actual partial answer/)
  const retried = await readNativeTimeline({ ...args, retriedJobIds: [original.context.jobId], method: 'after', cursor: changed.snapshot.cursor })
  assert.equal(retried.ok, false)
  assert.equal(retried.snapshot.turns[0].outcome.phoneInterruption.retryable, false)
  assert.deepEqual(original.events[1].message.content, [{ type: 'text', text: 'Actual partial answer' }])
})

test('backend interrupted custody cannot override a completed native journal', async () => {
  const args = input(), original = job('done')
  original.events = [{ type: 'message_end', message: { role: 'user', content: original.prompt } },
    { type: 'message_end', message: { role: 'assistant', content: 'Done', stopReason: 'stop' } }]
  args.jobs = [original]
  args.interruptedInputs = [{ id: original.context.jobId, prompt: original.prompt, status: 'interrupted' }]
  const result = await readNativeTimeline(args)
  assert.equal(result.turns.length, 1)
  assert.equal(result.turns[0].outcome.kind, 'done')
  assert.equal(result.turns.flatMap(turn => turn.items).filter(item => item.kind === 'message' && item.role === 'user').length, 1)
})

test('an admitted interruption stays before its running successor in the real input order', async () => {
  const args = input(), older = job(), successor = job('running')
  args.jobs = [successor]
  args.interruptedInputs = [{ id: older.context.jobId, prompt: older.prompt, status: 'interrupted' }]
  args.inputOrder = [older.context.jobId, successor.context.jobId]
  const result = await readNativeTimeline(args)
  assert.equal(result.turns.length, 2)
  assert.equal(result.turns[0].outcome.phoneInterruption.jobId, older.context.jobId)
  assert.equal(result.turns[1].outcome, undefined)
})

test('a failed turn shows its reason in the private chat: the provider error, or the host stopping a looping turn', async () => {
  const said = '429 Too Many Requests: rate limit exceeded'
  const failed = job('failed'); failed.error = said
  failed.events = [
    { type: 'message_end', message: { role: 'user', content: failed.prompt, timestamp: 1 } },
    { type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: said, timestamp: 2 } },
  ]
  const looped = job('failed'); looped.error = 'Stopped: message_send was refused 3 times with the same arguments'
  looped.events = [
    { type: 'message_end', message: { role: 'user', content: looped.prompt, timestamp: 3 } },
    { type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'aborted', errorMessage: 'This operation was aborted', timestamp: 4 } },
  ]
  const result = await readNativeTimeline({ ...input(), jobs: [failed, looped] })
  assert.deepEqual(result.turns.map(turn => [turn.outcome.kind, turn.outcome.detail]), [['error', said], ['error', looped.error]])
})

test('a stopped reply ran until the stop', async () => {
  const stopped = job('cancelled')
  stopped.events = [{ type: 'message_end', message: { role: 'user', content: stopped.prompt, timestamp: 1_000 } }]
  stopped.cancelledAtMs = 13_000
  const [turn] = (await readNativeTimeline({ ...input(), jobs: [stopped] })).turns
  assert.equal(turn.outcome.kind, 'cancelled')
  assert.equal(turn.endedAt - turn.startedAt, 12_000)
})

test('a reply stopped before the phone recorded anything is not timed from the task before', async () => {
  const done = job('done'), stopped = job('cancelled')
  done.events = [{ type: 'message_end', message: { role: 'user', content: done.prompt, timestamp: 1_000 } },
    { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], stopReason: 'stop', timestamp: 2_000 } }]
  stopped.cancelledAtMs = 7_200_000
  const turn = (await readNativeTimeline({ ...input(), jobs: [done, stopped] })).turns[1]
  assert.equal(turn.outcome.kind, 'cancelled')
  assert.equal(turn.endedAt - turn.startedAt, 0)
})

test('after the calendar is lost the owner keeps the session, with one line where the agent stopped seeing it', async () => {
  const said = (epoch, text, more = {}) => {
    const row = { ...job('done'), prompt: text, ...more }
    row.context.contextEpoch = epoch
    row.events = [{ type: 'message_end', message: { role: 'user', content: text } }, { type: 'message_end', message: { role: 'assistant', content: `Re: ${text}`, stopReason: 'stop' } }]
    return row
  }
  const lines = turns => turns.flatMap(turn => turn.items).map(item => item.text ?? item.title)
  const args = { ...input(), accessChanged: 'ACCESS CHANGED' }
  // Only the second task read the calendar; the agent continues neither.
  args.jobs = [said('one', 'hello'), said('one', 'dinner at eight', { contextInvalidated: true })]
  const lost = await readNativeTimeline(args)
  const before = ['hello', 'Re: hello', 'dinner at eight', 'Re: dinner at eight', 'ACCESS CHANGED']
  assert.deepEqual(lines(lost.turns), before)
  assert.equal(lost.turns.at(-1).outcome.kind, 'done')
  // A notice would be folded into "Worked for 0s"; this row always stands in the chat.
  assert.equal(lost.turns.at(-1).items[0].kind, 'context-reset')
  args.jobs.push(said('two', 'next'))
  const next = await readNativeTimeline({ ...args, method: 'after', cursor: lost.cursor })
  assert.equal(next.ok, true)
  assert.deepEqual(lines(next.batch.turns), ['next', 'Re: next'])
  assert.deepEqual(lines((await readNativeTimeline(args)).turns), [...before, 'next', 'Re: next'])
})
