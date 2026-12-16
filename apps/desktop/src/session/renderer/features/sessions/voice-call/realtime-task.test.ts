import { zhCNVoiceMessages } from '@renderer/localization/messages-voice'
import { describe, expect, it, vi } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { RealtimeTask } from './realtime-task'

function turn(id: string, status?: 'done' | 'error', text = '任务', turnId = 'turn'): TranscriptTurn {
  return {
    id: turnId, seq: 1, initiator: 'user', startedAt: 1,
    items: [
      { kind: 'message', id: 'user', role: 'user', text, _meta: { guguClientMessageId: id } },
      { kind: 'message', id: 'answer', role: 'assistant', text: '目录里有 README.md。' },
    ],
    ...(status ? { outcome: { kind: status } } : {}),
  } as TranscriptTurn
}

function setup(needsPermission = () => true, turnIds: 'timeline' | 'reference' = 'reference') {
  const submit = vi.fn(async (_text: string, _id: string) => {})
  const cancel = vi.fn(async (_id: string, _turn?: string) => ({ message: '已请求停止。', removed: false }))
  const result = vi.fn()
  const onDelegated = vi.fn()
  const task = new RealtimeTask({ turnIds, translate: key => zhCNVoiceMessages[key as keyof typeof zhCNVoiceMessages] ?? key, submit, cancel, result, onDelegated, needsPermission })
  return { task, submit, cancel, result, onDelegated }
}

describe('realtime delegation', () => {
  it('returns only the matching settled Agent reply under the original call ID', async () => {
    const { task, submit, result } = setup()
    await task.call('request', 'delegate_task', '{"task":"查看目录"}')
    await task.call('request', 'delegate_task', '{"task":"重复请求"}')
    expect(submit).toHaveBeenCalledTimes(1)
    const id = submit.mock.calls[0]![1]
    task.observe(turn('other', 'done'), true)
    task.observe(turn(id), false)
    expect(result).not.toHaveBeenCalled()
    await task.call('status', 'task_status', {})
    expect(result).toHaveBeenCalledWith('status', expect.stringContaining('审批'))
    const batch = [turn(id, 'done'), turn('newer', 'done')]
    task.observeTranscript(batch)
    task.observeTranscript(batch)
    expect(result).toHaveBeenCalledTimes(2)
    expect(result).toHaveBeenLastCalledWith('request', '目录里有 README.md。', expect.objectContaining({ id: expect.any(String) }))
  })

  it('cancels the identified task and reports execution failure without reading partial output', async () => {
    const { task, submit, result, cancel } = setup()
    await task.call('request', 'delegate_task', { task: '查看目录' })
    const id = submit.mock.calls[0]![1]
    task.observe(turn(id), false)
    expect(cancel).not.toHaveBeenCalled()
    await task.call('stop', 'cancel_task', {})
    expect(cancel).toHaveBeenCalledWith(id, 'turn')
    task.observe(turn(id, 'error'), true)
    expect(result).toHaveBeenLastCalledWith('request', expect.stringContaining('执行失败'), expect.any(Object))
  })
})

it('falls back to the newly started settled user turn when the host rewrites the client id', async () => {
  const { task, submit, result } = setup()
  await task.call('request', 'delegate_task', { task: '查看目录' })
  const id = submit.mock.calls[0]![1]
  const fallback = { ...turn('host-generated-id', 'done'), startedAt: Date.now() + 1 }
  task.observeTranscript([fallback])
  expect(result).toHaveBeenLastCalledWith('request', expect.stringContaining('目录里有 README.md'), expect.any(Object))
  expect(id).not.toBe('host-generated-id')
})


it('matches a new completed Agent turn by delegated prompt text when the host rewrites its ID and clock', async () => {
  const { task, result } = setup()
  task.observeTranscript([turn('old-message', 'done', '查看目录', 'old-turn')])
  await task.call('request', 'delegate_task', { task: '查看目录' })
  task.observeTranscript([turn('new-host-id', 'done', '查看目录', 'new-turn')])
  expect(result).toHaveBeenLastCalledWith('request', expect.stringContaining('目录里有 README.md'), expect.any(Object))
})

it('does not mistake an earlier identical request for the new delegated task', async () => {
  const { task, result } = setup()
  const previous = turn('old-message', 'done', '查看目录', 'old-turn')
  task.observeTranscript([previous])
  await task.call('request', 'delegate_task', { task: '查看目录' })
  task.observeTranscript([previous])
  expect(result).not.toHaveBeenCalled()
})

it('waits for the actual outcome after the optimistic user turn appears in committed history', async () => {
  const { task, submit, result } = setup()
  await task.call('request', 'delegate_task', { task: '查看目录' })
  const id = submit.mock.calls[0]![1]
  const queued = turn(id)
  task.observeTranscript([{ ...queued, items: queued.items.slice(0, 1) }])
  expect(result).not.toHaveBeenCalled()
  task.observeTranscript([queued, turn(id, 'done', '任务', 'settled')])
  expect(result).toHaveBeenCalledExactlyOnceWith('request', '目录里有 README.md。', expect.objectContaining({ id: expect.any(String) }))
})

it('starts acknowledgement during a valid submission, once per accepted delegation', async () => {
  const { task, submit, onDelegated } = setup()
  const submission = Promise.withResolvers<void>()
  submit.mockReturnValueOnce(submission.promise)
  await task.call('invalid', 'delegate_task', { task: '' })
  expect(onDelegated).not.toHaveBeenCalled()
  const pending = task.call('request', 'delegate_task', { task: '查天气' })
  expect(submit).toHaveBeenCalledOnce()
  expect(onDelegated).toHaveBeenCalledExactlyOnceWith('查天气')
  await task.call('request', 'delegate_task', { task: '查天气' })
  await task.call('busy', 'delegate_task', { task: '查看目录' })
  expect(onDelegated).toHaveBeenCalledOnce()
  submission.resolve()
  await pending
})

it('reports a stable final reply when the native turn ends without an outcome', async () => {
  vi.useFakeTimers()
  const { task, submit, result } = setup(() => false)
  await task.call('request', 'delegate_task', { task: '查天气' })
  const id = submit.mock.calls[0]![1]
  const pending = turn(id, undefined, '查天气', 'weather')
  const final = { ...pending, items: [
    pending.items[0]!,
    { kind: 'message' as const, id: 'answer', seq: 2, role: 'assistant' as const, text: '北京明天晴。' },
  ] }
  task.observeTranscript([], pending, false)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(result).not.toHaveBeenCalled()
  task.observeTranscript([], pending, true)
  await vi.advanceTimersByTimeAsync(1_000)
  task.observeTranscript([], final, true)
  expect(result).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1_499)
  expect(result).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(result).toHaveBeenCalledExactlyOnceWith('request', '北京明天晴。', expect.objectContaining({ task: '查天气' }))
  task.observeTranscript([turn(id, 'done')])
  expect(result).toHaveBeenCalledOnce()
  vi.useRealTimers()
})

it.each([['timeline', 'session:source:abc'], ['reference', 'source:abc']] as const)(
  'uses the %s ID for approval and cancellation of the delegated turn', async (turnIds, expected) => {
    const approval = vi.fn(() => true)
    const { task, submit, cancel } = setup(approval, turnIds)
    await task.call('request', 'delegate_task', { task: '任务' })
    const id = submit.mock.calls[0]![1]
    const active = { ...turn(id, undefined, '任务', 'session:source:abc'), referenceId: 'source:abc' }
    task.observeTranscript([], active)
    await task.call('status', 'task_status', {})
    expect(approval).toHaveBeenCalledWith(expected)
    await task.call('stop', 'cancel_task', {})
    expect(cancel).toHaveBeenCalledExactlyOnceWith(id, expected)
    task.observeTranscript([turn(id, 'done')])
    await task.call('again', 'cancel_task', {})
    expect(cancel).toHaveBeenCalledOnce()
  },
)
