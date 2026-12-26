import { setPhoneLocale } from './phone-text.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createPhoneLiveProjection, createPhonePiObserver } from './phone-agent-live.mjs'
import { toolCallStart, toolCallResult } from '../../../packages/session-core/src/session-record/sources/shared.ts'

test('real text deltas retain the same shared entry keys and message ID when authoritative Pi text arrives', () => {
  const live = createPhoneLiveProjection()
  const agent = { sessionId: randomUUID(), contextEpoch: randomUUID() }
  const job = { id: randomUUID(), contextEpoch: agent.contextEpoch, status: 'running' }
  live.accept(agent, job, { kind: 'message', id: 'live-message', at: 10 })
  live.accept(agent, job, { kind: 'delta', id: 'live-message', index: 0, textKind: 'text', text: '实时' })
  live.accept(agent, job, { kind: 'delta', id: 'live-message', index: 0, textKind: 'text', text: '回答' })
  const streaming = live.project(agent, []).pending
  assert.equal(streaming.map((entry) => entry.event.text).join(''), '实时回答')
  assert.ok(streaming.every((entry) => entry.event.kind === 'message' && !('update' in entry)))
  live.accept(agent, job, { kind: 'complete', id: 'live-message', at: 10, content: [{ type: 'text', text: '实时回答' }] })
  live.accept(agent, job, { kind: 'committed', id: 'live-message', recordId: 'provider-message' })
  const raw = [{ key: 'pi:provider-message#0', at: 10, event: { kind: 'message', role: 'assistant', messageId: 'pi:provider-message#0', text: '实时回答' } }]
  const persisted = live.project(agent, raw)
  assert.deepEqual(persisted.base, streaming)
  assert.deepEqual(persisted.pending, [])
  live.finish(agent, job)
  assert.deepEqual(live.project(agent, raw).base, streaming)
  live.reset(agent.sessionId)
  assert.deepEqual(live.project(agent, raw).base, raw)
})

test('tool declarations/results use the actual tool ID and disk handoff does not repeat output or images', () => {
  const live = createPhoneLiveProjection()
  const agent = { sessionId: randomUUID(), contextEpoch: randomUUID() }
  const job = { id: randomUUID(), contextEpoch: agent.contextEpoch, status: 'running' }
  live.accept(agent, job, { kind: 'message', id: 'tool-message', at: 10 })
  live.accept(agent, job, { kind: 'complete', id: 'tool-message', at: 10, content: [{ type: 'toolCall', id: 'actual-tool', name: 'phone_call', arguments: { name: 'calendar.events.list', args: {} } }] })
  live.accept(agent, job, { kind: 'tool', toolCallId: 'actual-tool', name: 'phone_call', args: {}, at: 11 })
  live.accept(agent, job, { kind: 'committed', id: 'tool-message', recordId: 'a1' })
  live.accept(agent, job, { kind: 'result', id: 'tool-result', toolCallId: 'actual-tool', at: 12, content: [{ type: 'text', text: '真实结果' }, { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }], isError: false })
  live.accept(agent, job, { kind: 'committed', id: 'tool-result', recordId: 'r1' })
  const first = live.project(agent, []).pending
  assert.equal(first.filter((entry) => entry.event.kind === 'tool_call').length, 1)
  const raw = [
    { key: 'pi:a1#0', at: 10, event: toolCallStart('actual-tool', 'phone_call', 'other', { name: 'calendar.events.list', args: {} }) },
    { key: 'pi:r1#0', at: 12, event: toolCallResult('actual-tool', 'completed', { text: '真实结果', images: [{ mimeType: 'image/png', data: 'aW1hZ2U=' }] }) },
  ]
  const persisted = live.project(agent, raw)
  assert.deepEqual(persisted.pending, [])
  assert.equal(persisted.base[0].key, first.find((entry) => entry.event.kind === 'tool_call').key)
  assert.equal(persisted.base[1].key, first.find((entry) => entry.event.kind === 'tool_update').key)
  assert.equal(persisted.base[1].event.toolCallId, 'actual-tool')
  assert.deepEqual(persisted.base[1].event.images, first.find((entry) => entry.event.kind === 'tool_update').event.images)
})

test('SDK observation resolves commit by message identity and emits only safe retry/compaction metadata', async () => {
  const events = []
  let leaf = null
  const observe = createPhonePiObserver({ jobId: randomUUID(), sessionManager: { getLeafEntry: () => leaf, getEntries: () => leaf ? [leaf] : [] }, emit: (event) => events.push(event) })
  const assistant = { role: 'assistant', timestamp: 12, content: [{ type: 'text', text: '实际 SDK 内容' }] }
  observe({ type: 'message_start', message: assistant })
  observe({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: '实际 SDK 内容' } })
  observe({ type: 'message_end', message: assistant })
  leaf = { type: 'message', id: 'actual-source-entry', message: assistant }
  await Promise.resolve()
  assert.equal(events.find((event) => event.kind === 'committed').recordId, 'actual-source-entry')
  observe({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: 'private-provider-error-body' })
  observe({ type: 'compaction_start', reason: 'overflow' })
  observe({ type: 'compaction_end', result: { summary: 'private-context-summary' }, aborted: false, willRetry: true })
  const notices = events.filter((event) => event.type === 'runtime_notice')
  // A compaction is the transcript's compaction step, ❌ a notice (its record entry carries the summary).
  assert.deepEqual(notices.map((event) => event.code), ['retry_start'])
  const compactions = events.filter((event) => event.kind === 'compaction')
  assert.deepEqual(compactions.map(({ id, status, trigger }) => ({ id: id.replace(/:[^:]+:/, ':job:'), status, trigger })),
    [{ id: 'phone-compaction:job:1', status: 'in_progress', trigger: 'automatic' }, { id: 'phone-compaction:job:1', status: 'completed', trigger: undefined }])
  assert.equal(JSON.stringify(events).includes('private-provider-error-body'), false)
  assert.equal(JSON.stringify(events).includes('private-context-summary'), false)
})

test('retry notices follow the App language', () => {
  const said = (locale) => {
    setPhoneLocale(locale)
    const events = []
    const observe = createPhonePiObserver({ jobId: randomUUID(), sessionManager: {}, emit: (event) => events.push(event) })
    observe({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000 })
    observe({ type: 'auto_retry_end', attempt: 1, success: true })
    return events.map(({ title, description }) => [title, description])
  }
  assert.deepEqual(said('en-US'), [['Retrying the model request', 'Attempt 1 of 3, waiting 2000 ms.'], ['The model request went through', 'Pi finished retry 1.']])
  assert.deepEqual(said('zh-CN'), [['模型请求正在重试', '第 1/3 次，等待 2000 毫秒。'], ['模型请求已恢复', 'Pi 已结束第 1 次重试。']])
})

test('a live compaction is drawn until Pi records it, and a failed one until its run finishes', () => {
  const live = createPhoneLiveProjection()
  const agent = { sessionId: randomUUID(), contextEpoch: randomUUID() }
  const job = { id: randomUUID(), contextEpoch: agent.contextEpoch, status: 'running' }
  live.accept(agent, job, { kind: 'compaction', id: 'phone-compaction:j:1', at: 20, status: 'in_progress', trigger: 'automatic' })
  assert.deepEqual(live.project(agent, []).pending.map((entry) => entry.event), [{ kind: 'compaction', compactionId: 'phone-compaction:j:1', status: 'in_progress', trigger: 'automatic' }])
  live.accept(agent, job, { kind: 'compaction', id: 'phone-compaction:j:1', at: 25, status: 'completed' })
  // Ended, not yet in the record: still drawn (done), ❌ a gap.
  assert.equal(live.project(agent, []).pending[0].event.status, 'completed')
  const recorded = [{ key: 'pi:c1#0', at: 25, event: { kind: 'compaction', compactionId: 'c1', status: 'completed', summary: 's' } }]
  assert.deepEqual(live.project(agent, recorded).pending, [])
  live.accept(agent, job, { kind: 'compaction', id: 'phone-compaction:j:2', at: 30, status: 'in_progress', trigger: 'manual' })
  live.accept(agent, job, { kind: 'compaction', id: 'phone-compaction:j:2', at: 31, status: 'failed', error: 'aborted' })
  assert.equal(live.project(agent, recorded).pending[0].event.status, 'failed')
  live.finish(agent, job)
  assert.deepEqual(live.project(agent, recorded).pending, [])
})

test('cancel/context rotation discards uncommitted drafts and late events cannot revive a completed job', () => {
  const live = createPhoneLiveProjection()
  const agent = { sessionId: randomUUID(), contextEpoch: randomUUID() }
  const job = { id: randomUUID(), contextEpoch: agent.contextEpoch, status: 'running' }
  live.accept(agent, job, { kind: 'message', id: 'cancelled-draft', at: 10 })
  live.accept(agent, job, { kind: 'delta', id: 'cancelled-draft', index: 0, textKind: 'text', text: '未落盘的半句' })
  assert.equal(live.project(agent, []).pending.length, 1)
  job.status = 'cancelled'
  live.finish(agent, job)
  live.accept(agent, job, { kind: 'message', id: 'late', at: 11 })
  assert.deepEqual(live.project(agent, []).pending, [])
  agent.contextEpoch = randomUUID()
  assert.deepEqual(live.project(agent, []).pending, [])
})

test('a user commit uses its actual Pi entry id, without guessing from text or time', async () => {
  const events = [], jobId = randomUUID(), user = { role: 'user', content: 'caption plus model-only file path' };
  let leaf = null;
  const observe = createPhonePiObserver({ jobId, sessionManager: { getLeafEntry: () => leaf, getEntries: () => leaf ? [leaf] : [] }, emit: event => events.push(event) });
  observe({ type: 'message_end', message: user });
  leaf = { type: 'message', id: 'actual-user', message: user };
  await Promise.resolve();
  assert.deepEqual(events, [{ type: 'pi_live', kind: 'committed', id: `phone-input:${jobId}`, recordId: 'actual-user' }]);
});

test('reply completion retains its observed original time when the provider has no timestamp', () => {
  const events = []
  const observe = createPhonePiObserver({ jobId: randomUUID(), sessionManager: { getLeafEntry: () => null, getEntries: () => [] }, emit: event => events.push(event) })
  const message = { role: 'assistant', content: [{ type: 'text', text: '真实回复' }] }
  observe({ type: 'message_start', message })
  message.timestamp = 10
  observe({ type: 'message_end', message })
  assert.equal(events.find(event => event.kind === 'complete').at, events.find(event => event.kind === 'message').at)
})
