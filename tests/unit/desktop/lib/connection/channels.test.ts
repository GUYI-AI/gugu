import { RealtimeClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createChannels } from '../../../../../apps/desktop/src/lib/connection/channels'
import { createClock } from '../../../../../apps/desktop/src/lib/connection/clock'
import { createLink } from '../../../../../apps/desktop/src/lib/connection/link'

/** The real realtime client over a server in this process: each socket's frames, in order, and what it answers. */
type Frame = { topic: string; event: string; payload: Record<string, unknown>; joinRef: string | null; ref: string | null }
const server = {
  /** New sockets: opened and served, closed at once, or left hanging. */
  reachable: 'yes' as 'yes' | 'refuses' | 'silent',
  latency: 20,
  refused: new Set<string>(),
  /** Nothing of a live socket arrives any more, and its close is never confirmed. */
  cut: false,
  /** Closes a socket as soon as it asks to join. */
  dropsJoins: false,
  sockets: [] as FakeSocket[],
  inFlight: 0, peak: 0,
}
class FakeSocket {
  readyState = 0
  bufferedAmount = 0
  binaryType = ''
  onopen: (() => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null
  onerror: ((error: unknown) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  frames: Frame[] = []
  constructor() {
    server.sockets.push(this)
    if (server.reachable === 'silent') return
    const opens = server.reachable === 'yes'
    setTimeout(() => {
      if (this.readyState !== 0) return
      if (!opens) { this.drop(); return }
      this.readyState = 1
      this.onopen?.()
    }, server.latency)
  }
  send(data: string) {
    const [joinRef, ref, topic, event, payload] = JSON.parse(data) as [string | null, string | null, string, string, Record<string, unknown>]
    this.frames.push({ topic: topic.replace('realtime:', ''), event, payload, joinRef, ref })
    if (server.dropsJoins && event === 'phx_join') { this.drop(); return }
    if (server.cut || !['phx_join', 'heartbeat', 'phx_leave'].includes(event)) return
    if (event === 'phx_join') { server.inFlight += 1; server.peak = Math.max(server.peak, server.inFlight) }
    const refused = event === 'phx_join' && server.refused.has(topic.replace('realtime:', ''))
    setTimeout(() => {
      if (event === 'phx_join') server.inFlight -= 1
      this.say(joinRef, ref, topic, 'phx_reply', refused ? { status: 'error', response: { reason: 'Unauthorized' } } : { status: 'ok', response: {} })
    }, server.latency)
  }
  say(joinRef: string | null, ref: string | null, topic: string, event: string, payload: unknown) {
    if (this.readyState === 1 && !server.cut) this.onmessage?.({ data: JSON.stringify([joinRef, ref, topic, event, payload]) })
  }
  push(topic: string, event: string, payload: unknown) {
    this.say(null, null, `realtime:${topic}`, 'broadcast', { type: 'broadcast', event, payload })
  }
  /** The server crashed this one channel. */
  fail(topic: string) {
    const join = this.frames.findLast(frame => frame.event === 'phx_join' && frame.topic === topic)!
    this.say(join.joinRef, join.ref, `realtime:${topic}`, 'phx_error', {})
  }
  drop() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code: 1006 }) }
  close() {
    if (this.readyState >= 2) return
    this.readyState = 2
    if (!server.cut) setTimeout(() => this.drop(), 1)
  }
}
const joins = (socket = server.sockets.at(-1)!) => socket.frames.filter(frame => frame.event === 'phx_join').map(frame => frame.topic)
const beats = (socket = server.sockets.at(-1)!) => socket.frames.filter(frame => frame.event === 'heartbeat').length

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(server, { reachable: 'yes', latency: 20, refused: new Set(), cut: false, dropsJoins: false, sockets: [], inFlight: 0, peak: 0 })
})
afterEach(() => { vi.useRealTimers() })

function start() {
  const sign = { token: 't1', expired: false, renewed: () => {} }
  const link = createLink({ online: true, expired: () => sign.expired, onCredential: (listener) => { sign.renewed = listener } })
  const realtime = new RealtimeClient('wss://backend.test/realtime/v1', {
    params: { apikey: 'anon' }, transport: FakeSocket as never, reconnectAfterMs: () => 2 ** 31 - 1,
  })
  const joinClock = createClock(() => link.state() === 'up')
  link.onBack(joinClock.wake)
  const channels = createChannels({
    realtime, link, joinClock, socketClock: createClock(link.online, [1_000, 2_000, 5_000, 10_000]),
    token: () => sign.token, expired: () => sign.expired,
  })
  channels.credentialChanged()
  const settled: string[][] = [], back = vi.fn()
  channels.onSettled((topics) => { settled.push([...topics]) })
  link.onBack(back)
  const states: string[] = []
  const listen = (topic: string) => channels.listen(topic, 'head', () => undefined, (state) => { states.push(`${topic} ${state}`) })
  return { channels, link, sign, realtime, settled, back, states, listen }
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

describe('joining', () => {
  it('1,000 topics: one join each, at most 32 waiting for an answer, told settled once', async () => {
    const { listen, settled } = start()
    for (let n = 0; n < 1_000; n += 1) listen(`chat:${n}:head`)
    await wait(5_000)
    expect(server.sockets).toHaveLength(1)
    expect(new Set(joins()).size).toBe(1_000)
    expect(joins()).toHaveLength(1_000)
    expect(server.peak).toBe(32)
    expect(settled.map(topics => topics.length)).toEqual([1_000])
  })

  it('a refused join is an answer: the rest stand, it settles, and the refused one waits on its own clock', async () => {
    const { listen, settled, states } = start()
    server.refused.add('b')
    for (const topic of ['a', 'b', 'c']) listen(topic)
    await wait(500)
    expect(states.sort()).toEqual(['a stood', 'b refused', 'c stood'])
    expect(settled).toHaveLength(1)
    expect(settled[0]!.sort()).toEqual(['a', 'b', 'c'])
    await wait(8_000)
    expect(joins().filter(topic => topic === 'b')).toHaveLength(4) // 0, 1, 3, 8 s
    server.refused.clear()
    await wait(10_000)
    expect(states.at(-1)).toBe('b stood')
    expect(settled.at(-1)).toEqual(['b'])
  })

  it('once nobody listens to a refused topic it is never asked for again', async () => {
    const { listen } = start()
    server.refused.add('gone')
    listen('a')
    const stop = listen('gone')
    await wait(500)
    stop()
    await wait(120_000)
    expect(joins().filter(topic => topic === 'gone')).toHaveLength(1)
  })

  it('left and listened to again at once: the new channel stands and hears its events', async () => {
    const { channels, listen } = start()
    listen('a')
    const stop = channels.listen('b', 'head', () => undefined)
    await wait(100)
    stop()
    const heard = vi.fn()
    channels.listen('b', 'head', heard)
    await wait(100)
    expect(channels.stands('b')).toBe(true)
    server.sockets[0]!.push('b', 'head', { n: 1 })
    server.sockets[0]!.push('b', 'other', { n: 2 })
    expect(heard.mock.calls).toEqual([[{ n: 1 }, 'head']])
  })

  it('the last listener gone, the socket is closed and none is opened', async () => {
    const { listen } = start()
    const stop = listen('a')
    await wait(100)
    stop()
    await wait(60_000)
    expect(server.sockets.map(socket => socket.readyState)).toEqual([3])
  })
})

describe('a channel that falls alone', () => {
  it('only it is joined again, and only it settles', async () => {
    const { listen, settled, states, back } = start()
    for (const topic of ['a', 'b', 'c']) listen(topic)
    await wait(200)
    server.sockets[0]!.fail('b')
    await wait(2_000)
    expect(joins()).toEqual(['a', 'b', 'c', 'b'])
    expect(states.slice(3)).toEqual(['b fell', 'b stood'])
    expect(settled.slice(1)).toEqual([['b']])
    expect(back).not.toHaveBeenCalled()
  })
})

describe('a break', () => {
  it('tries at 1, 2, 5, 10 and then every 10 s, sends nothing meanwhile, and joins each topic once on the new socket', async () => {
    const { listen, settled, back, states } = start()
    for (let n = 0; n < 150; n += 1) listen(`g${n}`)
    await wait(1_000)
    server.reachable = 'refuses'
    server.sockets[0]!.drop()
    const from = server.sockets.length
    await wait(180_000)
    expect(server.sockets.length - from).toBe(20) // after 1, 3, 8, 18 s, then 10 s each
    expect(server.sockets.slice(from).flatMap(socket => socket.frames)).toEqual([])
    server.reachable = 'yes'
    await wait(12_000)
    expect(joins()).toHaveLength(150)
    expect(server.sockets.at(-1)!.frames.filter(frame => frame.event === 'phx_leave')).toEqual([])
    expect(settled.map(topics => topics.length)).toEqual([150, 150])
    expect(back).toHaveBeenCalledTimes(1)
    expect(states.filter(state => state === 'g7 fell')).toHaveLength(1)
  })

  it('a long break over and the channels answered: the next break is tried from 1 s again', async () => {
    const { listen } = start()
    listen('a')
    await wait(200)
    server.reachable = 'refuses'
    server.sockets[0]!.drop()
    await wait(40_000)
    server.reachable = 'yes'
    await wait(10_100)
    const sockets = server.sockets.length
    server.sockets.at(-1)!.drop()
    await wait(1_100)
    expect(server.sockets).toHaveLength(sockets + 1)
  })

  it('offline by the OS: no attempt at all; online: one at once', async () => {
    const { listen, link } = start()
    listen('a')
    await wait(200)
    link.os(false)
    server.sockets[0]!.drop()
    await wait(60_000)
    expect(server.sockets).toHaveLength(1)
    link.os(true)
    await wait(50)
    expect(server.sockets).toHaveLength(2)
  })

  it('an answer comes while an attempt hangs in the dead network: that one is given up for a new one', async () => {
    const { listen, link } = start()
    listen('a')
    await wait(200)
    server.reachable = 'silent'
    server.sockets[0]!.drop()
    await wait(1_500)
    expect(server.sockets).toHaveLength(2)
    server.reachable = 'yes'
    link.request()('answered')
    await wait(400)
    expect(server.sockets).toHaveLength(3)
    expect(joins()).toEqual(['a'])
  })

  it('the link broke and came back with no close told: the open socket is asked and replaced, and back is said once', async () => {
    const { listen, link, back, channels } = start()
    listen('a')
    await wait(200)
    server.cut = true
    link.os(false)
    await wait(3_000)
    link.os(true)
    link.request()('answered')
    await wait(5_050)
    expect(channels.stands('a')).toBe(false)
    server.cut = false
    await wait(4_000)
    expect(server.sockets).toHaveLength(2)
    expect(channels.stands('a')).toBe(true)
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('a socket that opens and is dropped before its joins are answered: its clock goes on, and no return is said', async () => {
    const { listen, back } = start()
    listen('a')
    await wait(200)
    server.dropsJoins = true
    server.sockets[0]!.drop()
    await wait(60_000)
    expect(back.mock.calls.length).toBe(1) // the first socket after the break; none of the others
    expect(server.sockets.length).toBeLessThan(11)
  })
})

describe('the sign-in', () => {
  it('expired: the socket opens but nothing is joined until it is renewed, then with the new one', async () => {
    const { listen, sign, channels, back } = start()
    listen('a')
    await wait(200)
    sign.expired = true
    server.sockets[0]!.drop()
    await wait(20_000)
    expect(joins()).toEqual([])
    expect(back).not.toHaveBeenCalled()
    Object.assign(sign, { expired: false, token: 't2' })
    sign.renewed(); channels.credentialChanged()
    await wait(100)
    expect(server.sockets.at(-1)!.frames.filter(frame => frame.event === 'phx_join').map(frame => frame.payload.access_token)).toEqual(['t2'])
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('renewed while connected: the channels are given it and stay', async () => {
    const { listen, sign, channels, states } = start()
    listen('a')
    await wait(200)
    sign.token = 't2'; channels.credentialChanged()
    await wait(200)
    expect(server.sockets[0]!.frames.filter(frame => frame.event === 'access_token').map(frame => frame.payload)).toEqual([{ access_token: 't2' }])
    expect(states).toEqual(['a stood'])
  })
})

describe('back in the app', () => {
  /** The phone froze the page: time passed and no timer ran. */
  const freeze = (ms: number) => { vi.setSystemTime(Date.now() + ms) }

  it('nothing overdue: nothing is sent', async () => {
    const { listen, channels } = start()
    listen('a')
    await wait(20_000)
    const frames = server.sockets[0]!.frames.length
    channels.appReturned()
    await wait(1_000)
    expect(server.sockets[0]!.frames).toHaveLength(frames)
  })

  it('overdue and alive: one heartbeat, the socket stays, though the frozen timer comes due right after', async () => {
    const { listen, channels, states } = start()
    listen('a')
    await wait(24_900)
    freeze(300_000)
    server.latency = 300
    channels.appReturned()
    await wait(10_000)
    expect(beats()).toBe(1)
    expect(server.sockets).toHaveLength(1)
    expect(states).toEqual(['a stood'])
  })

  it('overdue and dead: given up after 5 s, connected again within 9 s', async () => {
    const { listen, channels } = start()
    listen('a')
    await wait(10_000)
    server.cut = true
    freeze(300_000)
    channels.appReturned()
    await wait(4_900)
    expect(channels.stands('a')).toBe(true)
    await wait(200)
    expect(channels.stands('a')).toBe(false)
    server.cut = false
    await wait(3_900)
    expect(channels.stands('a')).toBe(true)
    expect(server.sockets).toHaveLength(2)
  })

  it('a heartbeat is already out: no second one is sent, that one is waited for', async () => {
    const { listen, channels } = start()
    listen('a')
    await wait(24_900)
    server.latency = 2_000
    await wait(200)
    expect(beats()).toBe(1)
    freeze(60_000)
    channels.appReturned()
    await wait(3_000)
    expect(beats()).toBe(1)
    expect(channels.stands('a')).toBe(true)
  })

  it('the library gives up a heartbeat on its own: the same end, and its own reconnect stays off', async () => {
    const { listen, channels } = start()
    listen('a')
    await wait(1_000)
    server.cut = true
    await wait(50_000)
    expect(channels.stands('a')).toBe(false)
    server.cut = false
    await wait(60_000)
    expect(server.sockets).toHaveLength(2)
    expect(joins()).toEqual(['a'])
  })
})
