import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../lib/connection/link', () => ({ link: { onBack: () => () => undefined, onReturn: () => () => undefined } }))
vi.mock('./phoneHostRpc', () => ({ invokePhoneHost: vi.fn(), watchPhoneHost: vi.fn() }))
vi.mock('./phoneSessionSend', () => ({ sendPhoneSessionText: vi.fn() }))

const { createPhoneTimelineClient } = await import('./phoneTimelineClient')

const cursor = (seq: number) => ({ epoch: 'e', seq })
const after = (seq: number) => ({ ok: true, batch: { cursor: cursor(seq), turns: [] } })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function staged() {
  const reads: unknown[] = []
  let answer: (value: unknown) => void = () => undefined
  const invoke = vi.fn((_device: string, channel: string, args: unknown[]) => {
    reads.push({ channel, args })
    return new Promise((resolve) => { answer = resolve })
  })
  let push: (sessionId: string | null) => void = () => undefined
  const stopped = vi.fn()
  const watch = vi.fn(async (_device: string, changed: (sessionId: string | null) => void) => { push = changed; return stopped })
  const client = createPhoneTimelineClient(invoke as never, watch)
  const events: unknown[] = []
  client.subscribeSessionEvents('phone', 'sub', (result) => events.push(result))
  return { client, reads, invoke, watch, stopped, events, push: (id: string | null) => push(id), answer: (value: unknown) => answer(value) }
}

// The host pushes which session changed; nothing is read between pushes but the quiet read that keeps the line.
it('reads a watched session when its host says it changed, and not before', async () => {
  const s = staged()
  await s.client.subscribeSession('phone', 'session:S', 'sub', cursor(1))
  await vi.advanceTimersByTimeAsync(0)
  expect(s.watch).toHaveBeenCalledTimes(1)
  s.answer(after(1))
  await vi.advanceTimersByTimeAsync(0)
  const first = s.reads.length
  await vi.advanceTimersByTimeAsync(10_000)
  expect(s.reads).toHaveLength(first)

  s.push('other')
  await vi.advanceTimersByTimeAsync(0)
  expect(s.reads).toHaveLength(first)

  s.push('S')
  await vi.advanceTimersByTimeAsync(0)
  expect(s.reads).toHaveLength(first + 1)
  expect(s.reads.at(-1)).toMatchObject({ channel: 'sessionTimeline.sessionAfter', args: [{ conversationId: 'session:S', cursor: cursor(1) }] })
  s.answer(after(2))
  await vi.advanceTimersByTimeAsync(0)
  expect(s.events).toHaveLength(2)

  await vi.advanceTimersByTimeAsync(60_000)
  expect(s.reads).toHaveLength(first + 2)
})

// A change pushed while a read is out may be newer than what that read was answered: one more read follows it.
it('reads once more after a read that a push came during', async () => {
  const s = staged()
  await s.client.subscribeSession('phone', 'S', 'sub', cursor(1))
  await vi.advanceTimersByTimeAsync(0)
  const first = s.reads.length
  s.push('S')
  s.push('S')
  await vi.advanceTimersByTimeAsync(0)
  expect(s.reads).toHaveLength(first)
  s.answer(after(2))
  await vi.advanceTimersByTimeAsync(0)
  expect(s.reads).toHaveLength(first + 1)
  expect(s.reads.at(-1)).toMatchObject({ args: [{ cursor: cursor(2) }] })
})

it('stops watching the host once its last session is let go', async () => {
  const s = staged()
  await s.client.subscribeSession('phone', 'S', 'sub', cursor(1))
  await s.client.unsubscribeSession('phone', 'sub')
  await vi.advanceTimersByTimeAsync(0)
  expect(s.stopped).toHaveBeenCalledTimes(1)
})
