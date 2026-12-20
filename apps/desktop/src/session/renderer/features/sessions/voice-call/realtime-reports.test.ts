import { expect, it } from 'vitest'
import { RealtimeReports } from './realtime-reports'

const task = { id: 'one', task: '检查门锁', output: '验收码白色鲸鱼' }

it('retries a failed report and retains its result for follow-up after playback', () => {
  const reports = new RealtimeReports()
  reports.enqueue(task)
  expect(reports.begin()).toBe(true)
  expect(reports.read()).toEqual(task)
  reports.audio()
  reports.end()
  reports.interrupt()
  expect(reports.drained()).toBe(false)
  expect(reports.needsReport).toBe(true)
  expect(reports.begin()).toBe(true)
  expect(reports.read()).toEqual(task)
  expect(reports.drained()).toBe(false)
  reports.audio()
  reports.end()
  expect(reports.drained()).toBe(true)
  expect(reports.needsReport).toBe(false)
  expect(reports.read()).toEqual(task)
})

it('releases the report gate after two seconds of silence even without a provider speech-end event', () => {
  const reports = new RealtimeReports()
  reports.speechStarted()
  reports.enqueue(task)

  for (let i = 0; i < 50; i++) expect(reports.observeMicSpeech(false)).toBe(false)
  expect(reports.observeMicSpeech(true)).toBe(false)
  for (let i = 0; i < 99; i++) expect(reports.observeMicSpeech(false)).toBe(false)
  expect(reports.waitingForSpeechEnd).toBe(true)

  expect(reports.observeMicSpeech(false)).toBe(true)
  expect(reports.waitingForSpeechEnd).toBe(false)
  expect(reports.needsReport).toBe(true)
  expect(reports.read()).toEqual(task)
})

it('bounds retries without losing the result or blocking subsequent reports', () => {
  const reports = new RealtimeReports()
  reports.enqueue(task)
  for (let i = 0; i < 3; i++) {
    expect(reports.begin()).toBe(true)
    expect(reports.read()).toEqual(task)
    reports.interrupt()
  }
  expect(reports.needsReport).toBe(false)
  expect(reports.begin()).toBe(false)

  const next = { ...task, id: 'two' }
  reports.enqueue(next)
  expect(reports.begin()).toBe(true)
  expect(reports.read()).toEqual(next)
  reports.audio()
  reports.end()
  expect(reports.drained()).toBe(true)
  expect(reports.needsReport).toBe(false)
  expect(reports.read()).toEqual(task)
})

it('delivers the current turn over its original tool call exactly once', () => {
  const reports = new RealtimeReports()
  const result = { ...task, callId: 'call-1', userTurn: 1 }
  reports.enqueue(result)
  expect(reports.nextDelivery(1)).toEqual({ type: 'tool', callId: 'call-1', report: result })
  expect(reports.nextDelivery(1)).toBeUndefined()
  reports.audio()
  reports.end()
  expect(reports.drained()).toBe(true)
  expect(reports.nextDelivery(1)).toBeUndefined()
  expect(reports.read()).toEqual(result)
})

it('speaks after a new user turn and removes the result only after playback', () => {
  const reports = new RealtimeReports()
  const result = { ...task, callId: 'call-1', userTurn: 1 }
  reports.enqueue(result)
  expect(reports.nextDelivery(2)).toEqual({ type: 'binary', report: result })
  expect(reports.nextDelivery(2)).toBeUndefined()
  reports.audio()
  expect(reports.drained()).toBe(false)
  reports.end()
  expect(reports.drained()).toBe(true)
  expect(reports.nextDelivery(2)).toBeUndefined()
  expect(reports.read()).toEqual(result)
})

it('retries a silent original tool result through the binary protocol', () => {
  const reports = new RealtimeReports()
  const result = { ...task, callId: 'call-1', userTurn: 1 }
  reports.enqueue(result)
  expect(reports.nextDelivery(1)?.type).toBe('tool')
  reports.interrupt()
  expect(reports.nextDelivery(1)).toEqual({ type: 'binary', report: result })
})

it.each(['audio', 'draining'])('does not restart a report interrupted during %s', stage => {
  const reports = new RealtimeReports()
  reports.enqueue(task)
  reports.begin()
  reports.audio()
  if (stage === 'draining') reports.end()
  reports.interrupt('barge-in')
  expect(reports.read()).toEqual(task)
  expect(reports.nextDelivery(2)).toBeUndefined()
  expect(reports.active).toBe(false)
})

it('still delivers unheard results after speech and preserves later queued work', () => {
  const reports = new RealtimeReports()
  reports.enqueue(task)
  reports.begin()
  reports.interrupt('barge-in')
  expect(reports.nextDelivery(2)?.report).toEqual(task)
  reports.enqueue({ ...task, id: 'next' })
  reports.audio()
  reports.interrupt('barge-in')
  expect(reports.nextDelivery(3)?.report.id).toBe('next')
})
