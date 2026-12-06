// @@@rejoin-on-open: a socket restarted while its old connection never reports its close (a phone resumed from the
// background: the link is dead and close() does not complete in time) must rejoin its channels on the new connection.
// Phoenix's teardown waits ~1.5 s for the close, then drops the old connection's onclose, the only place that errors the
// channels; they stayed "joined" and the new socket sent no phx_join, so nothing arrived until a reload. Same assembly as
// the product: the real RealtimeClient with the app's rejoinStaleChannelsOnOpen.
import { RealtimeClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { rejoinStaleChannelsOnOpen } from '../../../../apps/desktop/src/lib/account/realtimeRejoinOnOpen'

type Frame = [string | null, string | null, string, string, Record<string, unknown>]

class FrozenLinkSocket {
  static readonly instances: FrozenLinkSocket[] = []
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
    FrozenLinkSocket.instances.push(this)
    setTimeout(() => { this.readyState = 1; this.onopen?.() }, 10)
  }
  send(data: string) {
    const frame = JSON.parse(data) as Frame
    this.sent.push(frame)
    const [joinRef, ref, topic, event] = frame
    if (event === 'phx_join') setTimeout(() => this.reply(joinRef, ref, topic), 10)
  }
  // The link is dead: the close handshake never completes, so no close event comes.
  close() { this.readyState = 2 }
  joins() { return this.sent.filter(([, , , event]) => event === 'phx_join').map(([, , topic]) => topic) }
  private reply(joinRef: string | null, ref: string | null, topic: string) {
    this.onmessage?.({ data: JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: { postgres_changes: [] } }]) })
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  FrozenLinkSocket.instances.length = 0
})
afterEach(() => {
  vi.useRealTimers()
})

it('a socket restarted over a link that never reports its close rejoins its channels on the new connection', async () => {
  const client = new RealtimeClient('ws://realtime.test/socket', {
    params: { apikey: 'anon' },
    transport: FrozenLinkSocket as unknown as typeof WebSocket,
  })
  rejoinStaleChannelsOnOpen(client)
  const statuses: string[] = []
  client.channel('chat:list').subscribe((status) => statuses.push(status))
  await vi.advanceTimersByTimeAsync(100)
  expect(statuses).toEqual(['SUBSCRIBED'])
  expect(FrozenLinkSocket.instances).toHaveLength(1)

  // The restart the app does on resume (and phoenix itself on visibilitychange): teardown, then connect.
  client.reconnectTimer.reset()
  client.reconnectTimer.callback()
  await vi.advanceTimersByTimeAsync(3_000)

  expect(FrozenLinkSocket.instances).toHaveLength(2)
  expect(FrozenLinkSocket.instances[1].joins()).toEqual(['realtime:chat:list'])
  expect(statuses.at(-1)).toBe('SUBSCRIBED')
  client.disconnect()
})
