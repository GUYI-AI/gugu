// @vitest-environment jsdom
// A feedback report's session part is asked of the process that holds the sessions; one that cannot answer is said in the
// report and never holds the form up.
import { afterEach, expect, it, vi } from 'vitest'
import { readSessionFeedback } from '../../../apps/desktop/src/lib/diagnostics/sessionFeedback'

const host = (invoke: (channel: string, context: unknown) => Promise<unknown>, state = 'open') =>
  vi.stubGlobal('__GUGU_TASK_HOST_BRIDGE__', { invoke, connection: { state: () => state, onStateChange: () => () => {} } })
afterEach(() => { vi.unstubAllGlobals() })

it('passes on what that process gives', async () => {
  const part = { pid: 7, journal: null, record: null, logs: { 'gugu-main.log': ['line'] } }
  const invoke = vi.fn(async () => part)
  host(invoke)
  await expect(readSessionFeedback({ sessionId: 's1' })).resolves.toEqual(part)
  expect(invoke).toHaveBeenCalledWith('feedback:session', { sessionId: 's1' })
})

it('says why there is none: a refusal, or a process that is not connected (never asked, so nothing waits)', async () => {
  host(() => Promise.reject(new Error('disk image is malformed')))
  await expect(readSessionFeedback({})).resolves.toEqual({ unavailable: 'Error: disk image is malformed' })
  const invoke = vi.fn()
  host(invoke, 'connecting')
  await expect(readSessionFeedback({})).resolves.toEqual({ unavailable: expect.stringContaining('not connected') })
  expect(invoke).not.toHaveBeenCalled()
})

it('a process that stalls is given up on, so the form opens', async () => {
  vi.useFakeTimers()
  try {
    host(() => new Promise(() => {}))
    const reading = readSessionFeedback({ sessionId: 's1' })
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(reading).resolves.toEqual({ unavailable: expect.stringContaining('did not answer') })
  } finally { vi.useRealTimers() }
})
