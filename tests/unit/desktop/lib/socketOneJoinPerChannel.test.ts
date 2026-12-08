// @vitest-environment jsdom
// Reconnect joins = channels (T19), on the real realtime client over a fake socket: a channel subscribed while the socket
// is down is joined once when it opens. Before @@@one-join-per-channel it was joined twice (its buffered join and
// Phoenix's rejoin), and the server closed the first.
import { afterEach, expect, it, vi } from 'vitest'

const wire = vi.hoisted(() => ({ sent: [] as unknown[][], socket: null as null | {
  readyState: number, onopen?: () => void, onclose?: (e: { code: number }) => void, onerror?: (e: unknown) => void,
  onmessage?: (e: { data: string }) => void } }))

vi.mock('../../../../apps/desktop/src/lib/supabase', async () => {
  const { RealtimeClient } = await import('@supabase/supabase-js')
  class FakeSocket {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3
    readyState = 0
    onopen?: () => void; onclose?: (e: { code: number }) => void; onerror?: (e: unknown) => void; onmessage?: (e: { data: string }) => void
    constructor() { wire.socket = this }
    send(data: string) {
      const frame = JSON.parse(data) as unknown[]
      wire.sent.push(frame)
      if (frame[3] === 'phx_join') queueMicrotask(() => this.onmessage?.({ data: JSON.stringify([frame[0], frame[1], frame[2], 'phx_reply', { status: 'ok', response: { postgres_changes: [] } }]) }))
    }
    close() { this.readyState = 3; this.onclose?.({ code: 1000 }) }
  }
  const realtime = new RealtimeClient('ws://stack/realtime/v1', {
    transport: FakeSocket as never, params: { apikey: 'anon' }, reconnectAfterMs: () => 2_147_483_647, heartbeatIntervalMs: 1_000_000_000,
  })
  return { dataClient: { realtime } }
})
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: { subscribeAppForeground: () => () => undefined } }))
vi.mock('../../../../apps/desktop/src/lib/account/realtimeSessionManager', () => ({
  restartRealtimeSocket: () => undefined, realtimeTokenExpired: () => false,
}))

import { dataClient } from '../../../../apps/desktop/src/lib/supabase'
import { installConnectionSignals } from '../../../../apps/desktop/src/lib/connection/connectionSignals'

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

  realtime.connect() // the socket clock reconnects
  wire.socket!.readyState = 1; wire.socket!.onopen?.()
  await vi.advanceTimersByTimeAsync(15_000)
  expect(wire.sent.filter((frame) => frame[3] === 'phx_join' && frame[2] === 'realtime:chat:opened-while-cut')).toHaveLength(1)
})
