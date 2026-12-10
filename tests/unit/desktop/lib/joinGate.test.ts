// @vitest-environment jsdom
// @@@join-gate on the real realtime client over a fake socket whose server answers joins one after another at a fixed
// rate (measured: 55–75 answers/s, ~180 ms round trip). Every join leaves through the owner's gate: at the socket, no more
// than JOINS_IN_FLIGHT await an answer, so none waits 10 s for it and none is sent twice. A join sent around the gate
// (a library that calls something other than Channel.rejoin) shows up here as more in flight than the gate allows.
import { resetConnectionOwner } from '../../../support/connectionOwner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const wire = vi.hoisted(() => ({
  socket: null as null | { readyState: number; onopen?: () => void; onclose?: (e: { code: number }) => void; onmessage?: (e: { data: string }) => void },
  joins: [] as Array<{ topic: string; at: number }>,
  awaiting: new Set<string>(), // refs sent and not answered
  maxAwaiting: 0,
  refused: new Set<string>(),
  serverFreeAt: 0,
  perJoinMs: 15, // ~66 answers per second
  halfTripMs: 90,
}))

vi.mock('../../../../apps/desktop/src/lib/supabase', async () => {
  const { RealtimeClient } = await import('@supabase/supabase-js')
  class FakeSocket {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3
    readyState = 0
    onopen?: () => void; onclose?: (e: { code: number }) => void; onerror?: (e: unknown) => void; onmessage?: (e: { data: string }) => void
    constructor() { wire.socket = this }
    send(data: string) {
      const frame = JSON.parse(data) as [string | null, string, string, string, unknown]
      if (frame[3] !== 'phx_join') return
      const topic = frame[2].replace(/^realtime:/, '')
      wire.joins.push({ topic, at: Date.now() })
      wire.awaiting.add(frame[1])
      wire.maxAwaiting = Math.max(wire.maxAwaiting, wire.awaiting.size)
      // One join at a time on the server, a half round trip each way.
      const arrives = Date.now() + wire.halfTripMs
      wire.serverFreeAt = Math.max(arrives, wire.serverFreeAt) + wire.perJoinMs
      const refused = wire.refused.has(topic)
      setTimeout(() => {
        wire.awaiting.delete(frame[1])
        if (this.readyState !== 1) return
        const response = refused ? { status: 'error', response: { reason: 'ChannelRateLimitReached: Too many channels' } } : { status: 'ok', response: { postgres_changes: [] } }
        this.onmessage?.({ data: JSON.stringify([frame[0], frame[1], frame[2], 'phx_reply', response]) })
      }, wire.serverFreeAt - Date.now() + wire.halfTripMs)
    }
    close() { this.readyState = 3; this.onclose?.({ code: 1000 }) }
  }
  const realtime = new RealtimeClient('ws://stack/realtime/v1', {
    transport: FakeSocket as never, params: { apikey: 'anon' }, reconnectAfterMs: () => 2_147_483_647, heartbeatIntervalMs: 1_000_000_000,
  })
  return { dataClient: { realtime, channel: realtime.channel.bind(realtime), removeChannel: realtime.removeChannel.bind(realtime) } }
})
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: { subscribeAppForeground: () => () => undefined, subscribeHostCloudAnswers: () => () => undefined } }))
vi.mock('../../../../apps/desktop/src/lib/account/realtimeSessionManager', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/account/realtimeSessionManager')>(),
  ensureRealtimeAuth: async () => undefined,
  realtimeTokenExpired: () => false,
}))

import { dataClient } from '../../../../apps/desktop/src/lib/supabase'
import { installConnectionSignals } from '../../../../apps/desktop/src/lib/connection/connectionSignals'
import { JOINS_IN_FLIGHT, onWave } from '../../../../apps/desktop/src/lib/connection/connectionOwner'
import { restartRealtimeSocket } from '../../../../apps/desktop/src/lib/account/realtimeSessionManager'
import { subscribeAuthenticatedRealtimeChannel, unsubscribeAuthenticatedRealtimeChannel, type ManagedRealtimeChannel } from '../../../../apps/desktop/src/lib/account/realtimeChannel'

const timedOut: string[] = []
let held: ManagedRealtimeChannel[] = []

beforeEach(() => {
  vi.useFakeTimers()
  resetConnectionOwner()
  installConnectionSignals()
  Object.assign(wire, { joins: [], maxAwaiting: 0, serverFreeAt: 0 })
  wire.awaiting.clear(); wire.refused.clear()
  timedOut.length = 0
})
afterEach(async () => {
  for (const channel of held) void unsubscribeAuthenticatedRealtimeChannel(channel)
  held = []
  if (wire.socket && wire.socket.readyState !== 3) { wire.socket.readyState = 3; wire.socket.onclose?.({ code: 1006 }) }
  await vi.advanceTimersByTimeAsync(60_000)
  vi.useRealTimers()
})

function subscribe(topic: string) {
  const channel = subscribeAuthenticatedRealtimeChannel(() => dataClient.realtime.channel(topic, { config: { private: true } }), topic, {
    onStatus: (status) => { if (status === 'TIMED_OUT') timedOut.push(topic) },
  })
  held.push(channel)
}

/** Opens a socket under `count` channels, then drops and reopens it: the reopen is the wave measured. */
async function reopenUnder(topics: readonly string[]): Promise<{ joins: Map<string, number>; answeredMs: number | null }> {
  restartRealtimeSocket()
  wire.socket!.readyState = 1; wire.socket!.onopen?.()
  for (const topic of topics) subscribe(topic)
  await vi.advanceTimersByTimeAsync(60_000) // the first wave stands
  wire.socket!.readyState = 3; wire.socket!.onclose?.({ code: 1006 })
  await vi.advanceTimersByTimeAsync(10)
  Object.assign(wire, { joins: [], maxAwaiting: 0, serverFreeAt: 0 })
  wire.awaiting.clear()
  timedOut.length = 0
  let answeredMs: number | null = null
  const opened = Date.now()
  const stop = onWave(() => { answeredMs ??= Date.now() - opened })
  restartRealtimeSocket()
  wire.socket!.readyState = 1; wire.socket!.onopen?.()
  await vi.advanceTimersByTimeAsync(120_000)
  stop()
  const joins = new Map<string, number>()
  for (const { topic } of wire.joins) joins.set(topic, (joins.get(topic) ?? 0) + 1)
  return { joins, answeredMs }
}

it.each([300, 1_000, 1_998])('%i channels on a reopened socket: one join each, never more than the gate allows awaiting, none timed out', async (count) => {
  const topics = Array.from({ length: count }, (_, index) => `chat:g-${index}:head`)
  const { joins, answeredMs } = await reopenUnder(topics)
  expect(joins.size).toBe(count)
  expect([...new Set(joins.values())]).toEqual([1])
  expect(wire.maxAwaiting).toBe(JOINS_IN_FLIGHT)
  expect(timedOut).toEqual([])
  // The server is the limit: count × 15 ms, plus one round trip.
  expect(answeredMs).toBeLessThanOrEqual(count * wire.perJoinMs + 2 * wire.halfTripMs + 100)
})

it('three refused channels retried by Phoenix hold no slot between their retries: the rest stand as fast as without them', async () => {
  const topics = Array.from({ length: 300 }, (_, index) => `chat:g-${index}:head`)
  const plain = (await reopenUnder(topics)).answeredMs!
  for (const channel of held) void unsubscribeAuthenticatedRealtimeChannel(channel)
  held = []
  await vi.advanceTimersByTimeAsync(1_000)

  for (const topic of ['chat:over-1:head', 'chat:over-2:head', 'chat:over-3:head']) wire.refused.add(topic)
  const standing = new Set<string>()
  const { joins } = await reopenUnder([...wire.refused, ...topics])
  for (const { topic } of wire.joins) if (!wire.refused.has(topic)) standing.add(topic)
  expect(standing.size).toBe(300)
  const lastJoinOfTheRest = Math.max(...wire.joins.filter(join => !wire.refused.has(join.topic)).map(join => join.at)) - wire.joins[0]!.at
  expect(lastJoinOfTheRest).toBeLessThanOrEqual(plain)
  expect(joins.get('chat:over-1:head')).toBeGreaterThan(1) // refused, and retried
  expect(timedOut).toEqual([])
})
