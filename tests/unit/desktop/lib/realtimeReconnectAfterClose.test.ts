// @@@reconnect-at-once + @@@closed-conn-teardown: a phone resumed from the background finds its connection dead; the close
// comes with a heartbeat still in the send buffer. The reconnect waited the library's first backoff step (1 s) and then
// phoenix's teardown waited for that buffer to drain (~1.5 s) before it opened a new connection. Same assembly as the
// product: the real RealtimeClient with the app's reconnect steps and connection hooks.
import { RealtimeClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { forgetClosedConnection, realtimeReconnectAfterMs, rejoinStaleChannelsOnOpen } from '../../../../apps/desktop/src/lib/account/realtimeRejoinOnOpen'

type Frame = [string | null, string | null, string, string, Record<string, unknown>]

class PhoneSocket {
  static readonly instances: PhoneSocket[] = []
  static opens = true
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readyState = 0
  binaryType = 'arraybuffer'
  bufferedAmount = 0
  sent: Frame[] = []
  onopen: (() => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  constructor(readonly url: string) {
    PhoneSocket.instances.push(this)
    setTimeout(() => PhoneSocket.opens ? this.open() : this.die(), 10)
  }
  send(data: string) {
    const frame = JSON.parse(data) as Frame
    this.sent.push(frame)
    const [joinRef, ref, topic, event] = frame
    if (event === 'phx_join') setTimeout(() => this.reply(joinRef, ref, topic), 10)
  }
  close() { this.readyState = 3 }
  // The link died while the app slept: the close arrives with the last heartbeat never sent.
  die() {
    this.bufferedAmount = 40
    this.readyState = 3
    this.onclose?.({ code: 1006 })
  }
  joins() { return this.sent.filter(([, , , event]) => event === 'phx_join').map(([, , topic]) => topic) }
  private open() { this.readyState = 1; this.onopen?.() }
  private reply(joinRef: string | null, ref: string | null, topic: string) {
    this.onmessage?.({ data: JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: { postgres_changes: [] } }]) })
  }
}

let client: RealtimeClient

beforeEach(() => {
  vi.useFakeTimers()
  PhoneSocket.instances.length = 0
  PhoneSocket.opens = true
  client = new RealtimeClient('ws://realtime.test/socket', {
    params: { apikey: 'anon' },
    transport: PhoneSocket as unknown as typeof WebSocket,
    reconnectAfterMs: realtimeReconnectAfterMs,
  })
  rejoinStaleChannelsOnOpen(client)
  forgetClosedConnection(client)
})
afterEach(() => {
  client.disconnect()
  vi.useRealTimers()
})

it('a connection that dies with a buffered heartbeat is opened again within 250 ms and rejoins its channels', async () => {
  const statuses: string[] = []
  client.channel('chat:list').subscribe((status) => statuses.push(status))
  await vi.advanceTimersByTimeAsync(100)
  expect(statuses).toEqual(['SUBSCRIBED'])

  PhoneSocket.instances[0].die()
  await vi.advanceTimersByTimeAsync(250)
  expect(PhoneSocket.instances).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(50)
  expect(PhoneSocket.instances[1].joins()).toEqual(['realtime:chat:list'])
  expect(statuses.at(-1)).toBe('SUBSCRIBED')
})

it('a connect that fails after that backs off 1 s, then 2 s', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
  client.channel('chat:list').subscribe()
  await vi.advanceTimersByTimeAsync(100)
  PhoneSocket.opens = false
  PhoneSocket.instances[0].die() // t = 0
  await vi.advanceTimersByTimeAsync(5) // at once: the second connection, which fails at +10 ms
  expect(PhoneSocket.instances).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(995) // t = 1000
  expect(PhoneSocket.instances).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(20) // the first backoff step, 1 s after that failure
  expect(PhoneSocket.instances).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(1_990) // t = 3010
  expect(PhoneSocket.instances).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(20) // 2 s after the third connection failed
  expect(PhoneSocket.instances).toHaveLength(4)
  vi.mocked(Math.random).mockRestore()
})
