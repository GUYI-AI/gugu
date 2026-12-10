// @vitest-environment jsdom
// @@@connection-recovery on the real realtime client over a fake socket: the library's own teardown, rejoin and heartbeat
// run as they do in the product. A socket that ends, by its close or by a heartbeat nobody answered, is opened again on
// our one clock however long its close takes; a channel the server closed is subscribed again on its own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Frame = [string | null, string, string, string, unknown]
type Wired = { readyState: number; dead: boolean; joinRef: Record<string, string>; onmessage?: (event: { data: string }) => void; close: () => void }
const wire = vi.hoisted(() => ({ sockets: [] as Wired[], joins: [] as Array<{ topic: string; at: number; socket: number }>, closeMs: 0, refuseOpen: false, refused: new Set<string>(), closes: new Set<string>() }))

vi.mock('../../../../apps/desktop/src/lib/supabase', async () => {
  const { RealtimeClient } = await import('@supabase/supabase-js')
  class FakeSocket {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3
    readyState = 0; bufferedAmount = 0; dead = false; joinRef: Record<string, string> = {}
    onopen?: () => void; onclose?: (event: { code: number }) => void; onerror?: () => void; onmessage?: (event: { data: string }) => void
    constructor() {
      wire.sockets.push(this)
      setTimeout(() => {
        if (wire.refuseOpen) { this.readyState = 3; this.onclose?.({ code: 1006 }) } else { this.readyState = 1; this.onopen?.() }
      }, 20)
    }
    answer(frame: unknown) { setTimeout(() => { if (this.readyState === 1 && !this.dead) this.onmessage?.({ data: JSON.stringify(frame) }) }, 50) }
    send(data: string) {
      const [joinRef, ref, topic, event] = JSON.parse(data) as Frame
      const name = topic.replace(/^realtime:/, '')
      if (event === 'phx_join') {
        wire.joins.push({ topic: name, at: Date.now(), socket: wire.sockets.indexOf(this) })
        this.joinRef[name] = joinRef!
        if (wire.refused.has(name)) { this.answer([joinRef, ref, topic, 'phx_reply', { status: 'error', response: { reason: 'Unauthorized' } }]); return }
      }
      if (event === 'phx_join' && wire.closes.has(name)) { this.answer([joinRef, null, topic, 'phx_close', {}]); return }
      this.answer([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: { postgres_changes: [] } }])
    }
    close() {
      if (this.readyState >= 2) return
      this.readyState = 2
      setTimeout(() => { this.readyState = 3; this.onclose?.({ code: 1006 }) }, wire.closeMs)
    }
  }
  const realtime = new RealtimeClient('ws://stack/realtime/v1', { transport: FakeSocket as never, params: { apikey: 'anon' }, reconnectAfterMs: () => 2_147_483_647, heartbeatIntervalMs: 25_000 })
  return { dataClient: { realtime, channel: realtime.channel.bind(realtime), removeChannel: realtime.removeChannel.bind(realtime) } }
})
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: { subscribeAppForeground: () => () => undefined, subscribeHostCloudAnswers: () => () => undefined } }))
vi.mock('../../../../apps/desktop/src/lib/account/realtimeSessionManager', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/account/realtimeSessionManager')>(),
  ensureRealtimeAuth: async () => undefined,
  realtimeTokenExpired: () => false,
}))

const { dataClient } = await import('../../../../apps/desktop/src/lib/supabase')
const { installConnectionSignals } = await import('../../../../apps/desktop/src/lib/connection/connectionSignals')
const owner = await import('../../../../apps/desktop/src/lib/connection/connectionOwner')
const { subscribeAuthenticatedRealtimeChannel, unsubscribeAuthenticatedRealtimeChannel } = await import('../../../../apps/desktop/src/lib/account/realtimeChannel')

const held: Array<ReturnType<typeof subscribeAuthenticatedRealtimeChannel>> = []
const stops: Array<() => void> = []
const go = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const subscribe = (topic: string) => {
  const channel = subscribeAuthenticatedRealtimeChannel(() => dataClient.channel(topic, { config: { private: true } }), topic)
  held.push(channel)
  return channel
}
const socket = () => wire.sockets.at(-1)!
/** The server ends one channel; the socket and every other channel stay. */
const serverCloses = (topic: string) => socket().onmessage?.({ data: JSON.stringify([socket().joinRef[topic], null, `realtime:${topic}`, 'phx_close', {}]) })
const joinsOf = (topic: string, since = 0) => wire.joins.filter((join) => join.topic === topic).map((join) => join.at - since)
const states = (...topics: string[]) => topics.map((topic) => owner.channelState(topic))

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  installConnectionSignals()
  owner.noteOs(true, { initial: true })
  Object.assign(wire, { closeMs: 0, refuseOpen: false })
  wire.sockets.length = 0; wire.joins.length = 0; wire.refused.clear(); wire.closes.clear()
})
afterEach(async () => {
  Object.assign(wire, { closeMs: 0, refuseOpen: false })
  wire.refused.clear(); wire.closes.clear()
  stops.splice(0).forEach((stop) => stop())
  for (const channel of held.splice(0)) void unsubscribeAuthenticatedRealtimeChannel(channel)
  await go(60_000)
  dataClient.realtime.disconnect()
  await go(60_000)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('a socket that answers no heartbeat', () => {
  it.each([0, 3_000])('is replaced once, when its close takes %i ms', async (closeMs) => {
    subscribe('a'); subscribe('b')
    await go(2_000)
    expect([wire.sockets.length, states('a', 'b')]).toEqual([1, ['stood', 'stood']])
    const atUnknown: unknown[] = []
    stops.push(owner.onLink((link) => { if (link !== 'up') atUnknown.push(link, states('a', 'b')) }))
    wire.closeMs = closeMs
    socket().dead = true
    await go(180_000)
    expect(wire.sockets).toHaveLength(2)
    expect(dataClient.realtime.isConnected()).toBe(true)
    expect(atUnknown).toEqual(['unknown', ['fell', 'fell']])
    expect(states('a', 'b')).toEqual(['stood', 'stood'])
    expect(wire.joins.filter((join) => join.socket === 1).map((join) => join.topic).sort()).toEqual(['a', 'b'])
  })
})

describe('a channel the server closed', () => {
  it('is subscribed again a second later on the same socket; the others and the socket are left alone', async () => {
    subscribe('a'); subscribe('b')
    await go(2_000)
    const waves: Array<readonly string[]> = []
    stops.push(owner.onWave((topics) => waves.push(topics)))
    const at = Date.now()
    serverCloses('a')
    await go(900)
    expect([states('a'), waves]).toEqual([['fell'], []]) // nothing was answered, so nobody reads for it
    await go(120_000)
    expect(states('a', 'b')).toEqual(['stood', 'stood'])
    expect([joinsOf('a', at).slice(1), joinsOf('b').length, wire.sockets.length]).toEqual([[1_000], 1, 1])
    expect(waves).toEqual([['a']]) // once it stands, what it missed is read
  })

  it('each time it asks is asked 1, 2, 5 and then every 10 s apart', async () => {
    wire.closes.add('a')
    subscribe('a'); subscribe('b')
    await go(40_000)
    const gaps = joinsOf('a').map((at, index, all) => index ? Math.floor((at - all[index - 1]!) / 1000) : 0)
    expect(gaps.slice(1)).toEqual([1, 2, 5, 10, 10, 10])
  })

  it('and refused when it asks again is an errored channel: the library rejoins it, no third channel is made', async () => {
    const made = vi.fn(() => dataClient.channel('a', { config: { private: true } }))
    held.push(subscribeAuthenticatedRealtimeChannel(made, 'a')); subscribe('b')
    await go(2_000)
    wire.refused.add('a')
    serverCloses('a')
    await go(30_000)
    expect([states('a'), made.mock.calls.length]).toEqual([['refused'], 2])
    wire.refused.delete('a')
    await go(15_000)
    expect([states('a'), made.mock.calls.length]).toEqual([['stood'], 2])
  })

  it('and let go while it waits is not subscribed again', async () => {
    const a = subscribe('a'); subscribe('b')
    await go(2_000)
    serverCloses('a')
    await go(500)
    void unsubscribeAuthenticatedRealtimeChannel(a)
    await go(120_000)
    expect(joinsOf('a')).toHaveLength(1)
  })

  it('before the socket fell is subscribed when the socket opens, though a request said the link is up before that', async () => {
    subscribe('a'); subscribe('b')
    await go(2_000)
    serverCloses('a')
    await go(10)
    wire.refuseOpen = true
    socket().close()
    await go(500)
    owner.noteRequest('answered')
    expect([owner.currentLink(), dataClient.realtime.isConnected()]).toEqual(['up', false])
    await go(3_000)
    wire.refuseOpen = false
    await go(60_000)
    expect(states('a', 'b')).toEqual(['stood', 'stood'])
    expect([joinsOf('a').length, joinsOf('b').length]).toEqual([2, 2])
  })

  it('that was the only one still wants a socket: one that falls meanwhile is opened again', async () => {
    subscribe('a')
    await go(2_000)
    serverCloses('a')
    await go(10)
    expect(dataClient.realtime.getChannels()).toHaveLength(0)
    socket().close()
    await go(60_000)
    expect([wire.sockets.length, states('a'), joinsOf('a').length]).toEqual([2, ['stood'], 2])
  })
})
