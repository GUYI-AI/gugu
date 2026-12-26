import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { oneVoiceCall, VOICE_CALL_LEASE_MS } from '../../../../apps/desktop/electron/agent-voice-call/one-call'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('keeps the latest call and never takes a replaced one for a new one', () => {
  const calls = oneVoiceCall()
  expect(calls.report('first')).toBe(true)
  expect(calls.report('second')).toBe(true)
  for (let i = 0; i < 10; i += 1) {
    vi.advanceTimersByTime(4_000)
    expect(calls.report('first')).toBe(false)
    expect(calls.report('second')).toBe(true)
  }
  expect(calls.report('third')).toBe(true)
  expect([calls.report('first'), calls.report('second'), calls.report('third')]).toEqual([false, false, true])
})

it('tells a replaced call so even when the call that replaced it has already ended', () => {
  const calls = oneVoiceCall()
  calls.report('first')
  calls.report('second')
  expect(calls.end('second')).toBe(true)
  expect(calls.report('first')).toBe(false)
  expect(calls.end('first')).toBe(false)
  expect(calls.isReplaced('first')).toBe(false)
})

it('forgets a replaced call once its lease and the call after it are over', () => {
  const calls = oneVoiceCall()
  calls.report('first')
  calls.report('second')
  vi.advanceTimersByTime(VOICE_CALL_LEASE_MS)
  expect(calls.isReplaced('first')).toBe(false)
})

it('replaces nothing when the call before it had stopped reporting', () => {
  const calls = oneVoiceCall()
  calls.report('first')
  vi.advanceTimersByTime(VOICE_CALL_LEASE_MS)
  calls.report('second')
  expect(calls.isReplaced('first')).toBe(false)
})

it('leaves the live call alone when the session of the new one does not take it', async () => {
  const calls = oneVoiceCall()
  const announce = (id: string, taken: boolean) => calls.announce(id, true, async () => taken)
  expect(await announce('first', true)).toBe(true)
  expect(await announce('second', false)).toBe(false)
  await expect(calls.announce('second', true, async () => { throw new Error('no runtime') })).rejects.toThrow('no runtime')
  expect(await announce('first', true)).toBe(true)
  expect(await announce('second', true)).toBe(true)
  const tell = vi.fn(async () => true)
  expect(await calls.announce('first', true, tell)).toBe('replaced')
  expect(await calls.announce('first', false, tell)).toBe('replaced')
  expect(tell).not.toHaveBeenCalled()
  expect(await calls.announce('second', false, tell)).toBe(true)
})

it('answers a report that another call overtook while its session was asked', async () => {
  const calls = oneVoiceCall()
  await calls.announce('first', true, async () => true)
  expect(await calls.announce('first', true, async () => calls.report('second'))).toBe('replaced')
  expect(calls.report('second')).toBe(true)
})
