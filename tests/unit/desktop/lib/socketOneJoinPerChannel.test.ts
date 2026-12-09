// @vitest-environment jsdom
// The socket on the real realtime client over a fake socket. Reconnect joins = channels (T19): a channel subscribed while the socket
// is down is joined once when it opens. Before @@@one-join-per-channel it was joined twice (its buffered join and
// Phoenix's rejoin), and the server closed the first.
import { afterEach, expect, it, vi } from 'vitest'

const wire = vi.hoisted(() => ({ sockets: 0, expired: false, answerMs: 0, sent: [] as unknown[][], socket: null as null | {
  readyState: number, onopen?: () => void, onclose?: (e: { code: number }) => void, onerror?: (e: unknown) => void,
  onmessage?: (e: { data: string }) => void } }))

vi.mock('../../../../apps/desktop/src/lib/supabase', async () => {
  const { RealtimeClient } = await import('@supabase/supabase-js')
  class FakeSocket {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3
    readyState = 0
    onopen?: () => void; onclose?: (e: { code: number }) => void; onerror?: (e: unknown) => void; onmessage?: (e: { data: string }) => void
    constructor() { wire.socket = this; wire.sockets += 1 }
    send(data: string) {
      const frame = JSON.parse(data) as unknown[]
      wire.sent.push(frame)
      const answer = () => { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify([frame[0], frame[1], frame[2], 'phx_reply', { status: 'ok', response: { postgres_changes: [] } }]) }) }
      if (frame[3] === 'phx_join') { if (wire.answerMs > 0) setTimeout(answer, wire.answerMs); else queueMicrotask(answer) }
    }
    close() { this.readyState = 3; this.onclose?.({ code: 1000 }) }
  }
  const realtime = new RealtimeClient('ws://stack/realtime/v1', {
    transport: FakeSocket as never, params: { apikey: 'anon' }, reconnectAfterMs: () => 2_147_483_647, heartbeatIntervalMs: 1_000_000_000,
  })
  return { dataClient: { realtime } }
})
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: { subscribeAppForeground: () => () => undefined, subscribeHostCloudAnswers: () => () => undefined } }))
vi.mock('../../../../apps/desktop/src/lib/account/realtimeSessionManager', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/account/realtimeSessionManager')>(),
  realtimeTokenExpired: () => wire.expired,
}))

import { dataClient } from '../../../../apps/desktop/src/lib/supabase'
import { installConnectionSignals } from '../../../../apps/desktop/src/lib/connection/connectionSignals'
import { restartRealtimeSocket } from '../../../../apps/desktop/src/lib/account/realtimeSessionManager'

afterEach(() => { vi.useRealTimers() })

it('joins a channel subscribed while the socket was down once when the socket opens', async () => {
  installConnectionSignals()
  vi.useFakeTimers()
  const realtime = dataClient.realtime
  realtime.connect()
  const channel = realtime.channel('chat:opened-while-cut', { config: { private: true } })
  channel.subscribe()
  // the attempt fails: the socket closes before it ever opened
  wire.socket!.onerror?.(new Error('cut')); wire.socket!.readyState = 3; wire.socket!.onclose?.({ code: 1006 })
  await vi.advanceTimersByTimeAsync(25_000) // the channel's rejoin timer runs while the socket is down
  expect(wire.sent.filter((frame) => frame[3] === 'phx_join')).toEqual([])

  restartRealtimeSocket() // the socket clock reconnects
  wire.socket!.readyState = 1; wire.socket!.onopen?.()
  await vi.advanceTimersByTimeAsync(15_000)
  expect(wire.sent.filter((frame) => frame[3] === 'phx_join' && frame[2] === 'realtime:chat:opened-while-cut')).toHaveLength(1)
})

// @@@socket-gate (T26: a reconnect with an expired token, its joins refused one every 5 s): Phoenix reconnects by itself
// when the page becomes visible. That connect goes through the owner's gate: not while the OS says offline, not on an
// expired token, not while the socket's clock is waiting; otherwise it goes.
it('a visibilitychange reconnect by Phoenix is held offline, on an expired token and while the clock waits', async () => {
  const visible = () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })) // it bubbles to window, where Phoenix listens
  }
  const setOnline = (online: boolean) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
    window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  }
  vi.useFakeTimers()
  restartRealtimeSocket()
  wire.socket!.readyState = 1; wire.socket!.onopen?.()
  await vi.advanceTimersByTimeAsync(10)
  // the socket drops uncleanly: its clock starts (1 s)
  wire.socket!.readyState = 3; wire.socket!.onclose?.({ code: 1006 })
  await vi.advanceTimersByTimeAsync(10)
  const before = wire.sockets
  visible()
  await vi.advanceTimersByTimeAsync(500) // Phoenix tears the old connection down first, then connects
  expect(wire.sockets, 'the clock is waiting').toBe(before)

  await vi.advanceTimersByTimeAsync(600) // the clock's step passes: its own reconnect opens a socket
  wire.socket!.readyState = 1; wire.socket!.onopen?.(); await vi.advanceTimersByTimeAsync(10)
  wire.socket!.readyState = 3; wire.socket!.onclose?.({ code: 1006 }); await vi.advanceTimersByTimeAsync(10)
  const afterClock = wire.sockets
  setOnline(false)
  visible()
  await vi.advanceTimersByTimeAsync(500) // Phoenix tears the old connection down first, then connects
  expect(wire.sockets, 'the OS says offline').toBe(afterClock)

  wire.expired = true
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
  window.dispatchEvent(new Event('online'))
  visible()
  await vi.advanceTimersByTimeAsync(500) // Phoenix tears the old connection down first, then connects
  expect(wire.sockets, 'the token has expired').toBe(afterClock)

  wire.expired = false
  visible()
  await vi.advanceTimersByTimeAsync(500) // Phoenix tears the old connection down first, then connects
  expect(wire.sockets, 'nothing holds it: it goes').toBe(afterClock + 1)
})

it('with the gate open, the library reconnecting and the owner reconnecting open one socket, not two', async () => {
  vi.useFakeTimers()
  const realtime = dataClient.realtime
  const ph = (realtime as unknown as { socketAdapter: { socket: { closeWasClean: boolean } } }).socketAdapter.socket
  if (wire.socket && wire.socket.readyState !== 3) { wire.socket.readyState = 3; wire.socket.onclose?.({ code: 1006 }) }
  await vi.advanceTimersByTimeAsync(60_000) // whatever clock step was running has passed
  wire.socket!.readyState = 3
  ph.closeWasClean = false
  const before = wire.sockets
  restartRealtimeSocket()
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  await vi.advanceTimersByTimeAsync(500)
  expect(wire.sockets).toBe(before + 1)
})

// A large account's rejoins answer over seconds (300 groups on a phone: the last at +7.86 s). One reconnect is still one
// join per channel: none is sent again while its answer is on the way, none twice from a buffer and a rejoin.
it.each([3_000, 8_000])('300 channels standing, the socket falls and is reconnected once: each is joined once on the new socket (answers after %i ms)', async (answerMs) => {
  vi.useFakeTimers()
  const realtime = dataClient.realtime
  restartRealtimeSocket()
  wire.socket!.readyState = 1; wire.socket!.onopen?.()
  const topics = Array.from({ length: 300 }, (_, index) => `chat:big-${index}:head`)
  for (const topic of topics) realtime.channel(topic, { config: { private: true } }).subscribe()
  await vi.advanceTimersByTimeAsync(100)
  wire.answerMs = answerMs
  wire.socket!.readyState = 3; wire.socket!.onclose?.({ code: 1006 }) // the phone slept: the socket is gone
  await vi.advanceTimersByTimeAsync(30_000) // the channels' rejoin timers and the socket clock run while it is down
  if (wire.socket!.readyState !== 3) { wire.socket!.readyState = 3; wire.socket!.onclose?.({ code: 1006 }) }
  const mark = wire.sent.length
  restartRealtimeSocket() // coming back: the owner reconnects now
  wire.socket!.readyState = 1; wire.socket!.onopen?.()
  await vi.advanceTimersByTimeAsync(60_000)
  const joins = wire.sent.slice(mark).filter(frame => frame[3] === 'phx_join' && String(frame[2]).startsWith('realtime:chat:big-'))
  const perTopic = new Map<string, number>()
  for (const frame of joins) perTopic.set(String(frame[2]), (perTopic.get(String(frame[2])) ?? 0) + 1)
  expect(perTopic.size).toBe(300)
  expect([...new Set(perTopic.values())]).toEqual([1])
  wire.answerMs = 0
  await realtime.removeAllChannels()
})
