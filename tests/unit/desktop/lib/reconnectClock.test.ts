// @vitest-environment jsdom
// @@@attempt-or-next and @@@up-is-back on the real realtime client over a fake socket. A socket clock tick that opens
// nothing leaves the next one due while a socket is wanted; the link coming up from not up is `back`, said once.
import { resetConnectionOwner } from '../../../support/connectionOwner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const wire = vi.hoisted(() => ({
  socket: null as null | { readyState: number; onopen?: () => void; onclose?: (e: { code: number }) => void; onmessage?: (e: { data: string }) => void },
  sockets: 0,
  expired: false,
  reachable: true, // false: every socket closes before it opens
  answerMs: 15,
}))

vi.mock('../../../../apps/desktop/src/lib/supabase', async () => {
  const { RealtimeClient } = await import('@supabase/supabase-js')
  class FakeSocket {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3
    readyState = 0
    onopen?: () => void; onclose?: (e: { code: number }) => void; onerror?: (e: unknown) => void; onmessage?: (e: { data: string }) => void
    constructor() {
      wire.socket = this; wire.sockets += 1
      setTimeout(() => {
        if (this.readyState !== 0) return
        if (wire.reachable) { this.readyState = 1; this.onopen?.() } else { this.readyState = 3; this.onclose?.({ code: 1006 }) }
      }, 5)
    }
    send(data: string) {
      const frame = JSON.parse(data) as [string | null, string, string, string, unknown]
      if (frame[3] !== 'phx_join') return
      setTimeout(() => {
        if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify([frame[0], frame[1], frame[2], 'phx_reply', { status: 'ok', response: { postgres_changes: [] } }]) })
      }, wire.answerMs)
    }
    close() { this.readyState = 3; this.onclose?.({ code: 1000 }) }
  }
  const realtime = new RealtimeClient('ws://stack/realtime/v1', {
    transport: FakeSocket as never, params: { apikey: 'anon' }, reconnectAfterMs: () => 2_147_483_647, heartbeatIntervalMs: 1_000_000_000,
  })
  return { dataClient: { realtime, channel: realtime.channel.bind(realtime), removeChannel: realtime.removeChannel.bind(realtime) } }
})
const host = vi.hoisted(() => ({ answer: null as null | (() => void) }))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: {
  subscribeAppForeground: () => () => undefined,
  subscribeHostCloudAnswers: (listener: () => void) => { host.answer = listener; return () => undefined },
} }))
vi.mock('../../../../apps/desktop/src/lib/account/realtimeSessionManager', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/account/realtimeSessionManager')>(),
  ensureRealtimeAuth: async () => undefined,
  realtimeTokenExpired: () => wire.expired,
}))

import { dataClient } from '../../../../apps/desktop/src/lib/supabase'
import { installConnectionSignals } from '../../../../apps/desktop/src/lib/connection/connectionSignals'
import { currentLink, noteRequest, onBack, onLink, onWave } from '../../../../apps/desktop/src/lib/connection/connectionOwner'
import { onRealtimeTokenWanted, restartRealtimeSocket } from '../../../../apps/desktop/src/lib/account/realtimeSessionManager'
import { subscribeAuthenticatedRealtimeChannel, unsubscribeAuthenticatedRealtimeChannel, type ManagedRealtimeChannel } from '../../../../apps/desktop/src/lib/account/realtimeChannel'

let held: ManagedRealtimeChannel[] = []
let backs = 0
let stops: Array<() => void> = []

beforeEach(async () => {
  vi.useFakeTimers()
  resetConnectionOwner()
  installConnectionSignals()
  Object.assign(wire, { expired: false, reachable: true })
  backs = 0
  stops = [onBack(() => { backs += 1 })]
})
afterEach(async () => {
  for (const stop of stops) stop()
  for (const channel of held) void unsubscribeAuthenticatedRealtimeChannel(channel)
  held = []
  wire.reachable = true
  if (wire.socket && wire.socket.readyState !== 3) { wire.socket.readyState = 3; wire.socket.onclose?.({ code: 1006 }) }
  await vi.advanceTimersByTimeAsync(120_000)
  vi.useRealTimers()
})

async function standing(count: number) {
  for (let index = 0; index < count; index += 1) {
    const topic = `chat:c-${index}:head`
    held.push(subscribeAuthenticatedRealtimeChannel(() => dataClient.realtime.channel(topic, { config: { private: true } }), topic))
  }
  restartRealtimeSocket()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(wire.socket!.readyState).toBe(1)
}
const drop = () => { wire.socket!.readyState = 3; wire.socket!.onclose?.({ code: 1006 }) }

it('the socket closing in the middle of a wave: the clock opens the next one, and the wave is answered on it', async () => {
  await standing(300)
  drop()
  await vi.advanceTimersByTimeAsync(1_100) // the clock's first step; the new socket opens and its wave goes out
  const before = wire.sockets
  drop() // in the middle of that wave
  let answered = 0
  stops.push(onWave(() => { answered += 1 }))
  await vi.advanceTimersByTimeAsync(3_000) // the second step (2 s)
  expect(wire.sockets).toBe(before + 1)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(wire.socket!.readyState).toBe(1)
  expect(answered).toBe(1)
})

it('the token expired: each clock step asks for a fresh one and opens nothing; the pushed token opens the socket', async () => {
  await standing(3)
  let asked = 0
  stops.push(onRealtimeTokenWanted(() => { asked += 1 }))
  wire.expired = true
  const before = wire.sockets
  drop()
  await vi.advanceTimersByTimeAsync(1_100)
  expect(asked).toBe(1)
  await vi.advanceTimersByTimeAsync(2_100)
  expect(asked).toBe(2) // the clock did not stop
  expect(wire.sockets).toBe(before)
  wire.expired = false
  await vi.advanceTimersByTimeAsync(5_100) // the next step finds a fresh token
  expect(wire.sockets).toBe(before + 1)
  expect(wire.socket!.readyState).toBe(1)
})

it('nothing subscribed when the clock ticks: the next subscribe opens the socket', async () => {
  await standing(1)
  for (const channel of held) await unsubscribeAuthenticatedRealtimeChannel(channel)
  held = []
  drop()
  await vi.advanceTimersByTimeAsync(2_000)
  const before = wire.sockets
  held.push(subscribeAuthenticatedRealtimeChannel(() => dataClient.realtime.channel('chat:later:head', { config: { private: true } }), 'chat:later:head'))
  await vi.advanceTimersByTimeAsync(1_000)
  expect(wire.sockets).toBe(before + 1)
  expect(wire.socket!.readyState).toBe(1)
})

it('requests answer while the socket cannot open: back once, the socket retried on its clock, no storm of reads', async () => {
  await standing(3)
  wire.reachable = false
  drop()
  expect(currentLink()).toBe('unknown')
  backs = 0
  const before = wire.sockets
  noteRequest('answered') // an HTTP answer after the break: the link is up, and that is back
  expect(currentLink()).toBe('up')
  expect(backs).toBe(1)
  for (let second = 0; second < 120; second += 1) { noteRequest('answered'); await vi.advanceTimersByTimeAsync(1_000) }
  expect(backs).toBe(1)
  expect(currentLink()).toBe('up')
  // back reconnected at once, then 1, 2, 5, 10, 10, … s (≈15 in 120 s): the clock, not one attempt per answer (120).
  expect(wire.sockets - before).toBeGreaterThanOrEqual(13)
  expect(wire.sockets - before).toBeLessThanOrEqual(16)
})

it('the socket standing again after a break with no request in between is back, once', async () => {
  await standing(3)
  drop()
  backs = 0
  await vi.advanceTimersByTimeAsync(1_100)
  expect(wire.socket!.readyState).toBe(1)
  expect(backs).toBe(1)
})

// @@@host-answers — the desktop's main process tells the owner each HTTP answer it gets (any status). The owner is the one
// place that dedupes: while the socket stands an answer is no evidence; while the link is not up the first one is back.
it('main-process answers while the socket stands: no link change, no back, nothing read', async () => {
  await standing(3)
  let changes = 0
  stops.push(onLink(() => { changes += 1 }))
  backs = 0
  const before = wire.sockets
  for (let index = 0; index < 20; index += 1) host.answer!()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(changes).toBe(0)
  expect(backs).toBe(0)
  expect(wire.sockets).toBe(before)
})

it('the link down after a long break: the first main-process answer is back, once, and the socket is retried at once', async () => {
  await standing(3)
  wire.reachable = false
  drop()
  noteRequest('failed') // a request of this process failed in the network: down
  expect(currentLink()).toBe('down')
  await vi.advanceTimersByTimeAsync(60_000) // the socket clock is at its longest step
  backs = 0
  wire.reachable = true
  const before = wire.sockets
  host.answer!() // the main process's read got through first
  expect(currentLink()).toBe('up')
  expect(backs).toBe(1)
  await vi.advanceTimersByTimeAsync(100) // not the clock's next step: at once
  expect(wire.sockets).toBe(before + 1)
  expect(wire.socket!.readyState).toBe(1)
  for (let index = 0; index < 5; index += 1) host.answer!()
  expect(backs).toBe(1)
})

it('the socket clock stops at 10 s: 1, 2, 5, 10, then every 10 s', async () => {
  await standing(1)
  wire.reachable = false
  const opened: number[] = []
  let last = wire.sockets
  drop()
  for (let ms = 0; ms < 60_000; ms += 100) {
    await vi.advanceTimersByTimeAsync(100)
    if (wire.sockets !== last) { last = wire.sockets; opened.push(ms + 100) }
  }
  const gaps = opened.slice(1).map((at, index) => Math.round((at - opened[index]!) / 1_000))
  expect(gaps.slice(0, 3)).toEqual([2, 5, 10])
  expect(Math.max(...gaps)).toBe(10)
})
