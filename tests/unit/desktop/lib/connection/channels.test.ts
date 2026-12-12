import { RealtimeClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createChannels } from '../../../../../apps/desktop/src/lib/connection/channels'
import { createClock } from '../../../../../apps/desktop/src/lib/connection/clock'
import { createLink } from '../../../../../apps/desktop/src/lib/connection/link'
import { FakeSocket, probe, resetServer, server, tries } from '../../../../support/realtimeServer'

const joins = (socket = server.sockets.at(-1)!) => socket.frames.filter(frame => frame.event === 'phx_join').map(frame => frame.topic)
const beats = (socket = server.sockets.at(-1)!) => socket.frames.filter(frame => frame.event === 'heartbeat').length

beforeEach(resetServer)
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
    realtime, link, joinClock, socketClock: createClock(() => true, [1_000, 2_000, 5_000, 10_000]),
    token: () => sign.token, expired: () => sign.expired, probe,
  })
  channels.credentialChanged()
  const settled: string[][] = [], back = vi.fn()
  channels.onSettled((topics) => { settled.push([...topics]) })
  link.onBack(back)
  const states: string[] = []
  const listen = (topic: string) => channels.listen(topic, 'head', () => undefined, (state) => { states.push(`${topic} ${state}`) })
  return { channels, link, sign, realtime, joinClock, settled, back, states, listen }
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

describe('how often the socket is tried in an outage', () => {
  /** The longest gap between two tries in each stretch of time, each try refused in 20 ms. */
  const gap = async (ms: number) => {
    const at: number[] = [], until = Date.now() + ms
    for (let seen = tries(); Date.now() < until;) {
      await wait(10)
      if (tries() > seen) { seen = tries(); at.push(Date.now()) }
    }
    return Math.max(...at.slice(1).map((time, i) => time - at[i]!))
  }
  async function away(waited: boolean) {
    const started = start()
    started.link.waitsWhile(() => waited)
    started.listen('a')
    await wait(500)
    server.reachable = 'refuses'
    server.sockets.at(-1)!.drop()
    return started
  }

  it('somebody waits: 2 s at the longest for 2 minutes, then 10 s; what the person does starts that over', async () => {
    const { link, channels } = await away(true)
    expect(await gap(118_000)).toBeLessThanOrEqual(2_050)
    await wait(4_000)
    const long = await gap(40_000)
    expect(long).toBeGreaterThan(9_900)
    expect(long).toBeLessThan(10_100)
    link.acted()
    await wait(1_100)
    expect(await gap(60_000)).toBeLessThanOrEqual(2_050)
    await wait(120_000)
    const before = tries()
    channels.appReturned()
    await wait(1)
    expect(tries()).toBe(before + 1)
    expect(await gap(60_000)).toBeLessThanOrEqual(2_050)
  })

  it('nobody waits: up to 10 s from the start', async () => {
    await away(false)
    expect(await gap(60_000)).toBeGreaterThan(9_900)
  })

  it('a connection that stood in between ends the count', async () => {
    await away(true)
    await wait(119_000)
    server.reachable = 'yes'
    await wait(3_000)
    server.reachable = 'refuses'
    server.sockets.at(-1)!.drop()
    expect(await gap(100_000)).toBeLessThanOrEqual(2_050)
  })
})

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

  it('1,000 topics and a server that answers no join: 32 every 10 s, each topic once before any of them twice, and it never settles', async () => {
    const { listen, settled } = start()
    server.mute = true
    for (let n = 0; n < 1_000; n += 1) listen(`chat:${n}:head`)
    await wait(60_500)
    expect(server.sockets).toHaveLength(1)
    expect(joins()).toHaveLength(7 * 32)
    expect(new Set(joins()).size).toBe(7 * 32)
    await wait(240_000)
    expect(joins()).toHaveLength(31 * 32)
    expect(new Set(joins()).size).toBe(31 * 32)
    expect(settled).toEqual([])
    server.mute = false
    await wait(60_000)
    expect(new Set(settled.flat()).size).toBe(1_000)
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

  it('signed out and in again, the first connection fails: no break, the one that stood was let go on purpose', async () => {
    const { listen, link } = start()
    const leave = listen('a')
    await wait(500)
    leave()
    await wait(500)
    server.reachable = 'refuses'
    listen('a')
    await wait(500)
    expect(server.sockets).toHaveLength(2)
    expect([link.state(), link.breaks()]).toEqual(['up', 0])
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

describe('a listener that throws', () => {
  it('when its channel stands: the other listeners are told, every topic stands, and the wave settles', async () => {
    const { channels, listen, settled, states } = start()
    channels.listen('0', 'head', () => undefined, () => { throw new Error('this listener is broken') })
    for (let n = 0; n < 40; n += 1) listen(String(n))
    const after = vi.fn()
    channels.onSettled(() => { throw new Error('this one too') })
    channels.onSettled(after)
    await wait(5_000)
    expect(states).toHaveLength(40)
    expect(settled.map(topics => topics.length)).toEqual([40])
    expect(after).toHaveBeenCalledTimes(1)
  })

  it('at an event: the others hear it', async () => {
    const { channels } = start()
    const heard = vi.fn()
    channels.listen('a', '*', () => { throw new Error('this listener is broken') })
    channels.listen('a', 'head', heard)
    await wait(1_000)
    server.sockets[0]!.push('a', 'head', { n: 1 })
    expect(heard).toHaveBeenCalledWith({ n: 1 }, 'head')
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
    const from = tries()
    await wait(180_000)
    expect(tries() - from).toBe(20) // after 1, 3, 8, 18 s, then 10 s each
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

  it('offline by the OS and never online again, the socket closed by the server: probed on the next turn, back, and what waited is read (统筹 12-12)', async () => {
    const { listen, link, channels, joinClock, back } = start()
    listen('a')
    await wait(200)
    link.os(false)
    server.sockets[0]!.drop()
    const read = vi.fn()
    joinClock.failed('roster', read)
    await wait(1_100)
    expect(server.probes).toBe(1)
    expect([link.state(), link.online(), back.mock.calls.length, read.mock.calls.length]).toEqual(['up', true, 1, 1])
    await wait(100)
    expect(server.sockets).toHaveLength(2)
    expect(joins()).toEqual(['a'])
    expect(channels.stands('a')).toBe(true)
  })

  it('online from the OS: one attempt at once, before the turn', async () => {
    const { listen, link } = start()
    listen('a')
    await wait(200)
    link.os(false)
    server.sockets[0]!.drop()
    await wait(300)
    link.os(true)
    await wait(50)
    expect([server.sockets.length, server.probes]).toEqual([2, 0])
  })

  it('the network swallows every handshake: each attempt is over after 10 s, said so, and the next is on the clock', async () => {
    const { listen, channels, states, settled } = start()
    server.reachable = 'silent'
    listen('a')
    await wait(9_900)
    expect([channels.answering(), states]).toEqual([true, []])
    await wait(200)
    expect([channels.answering(), states, settled]).toEqual([false, ['a unanswered'], []])
    await wait(1_000)
    expect(server.sockets).toHaveLength(2)
    server.reachable = 'yes'
    await wait(13_000)
    expect(server.sockets).toHaveLength(3)
    expect(states).toEqual(['a unanswered', 'a unanswered', 'a stood'])
    expect(channels.answering()).toBe(false)
  })

  it('an answer comes while an attempt hangs in the dead network: that one is given up for a new one', async () => {
    const { listen, link } = start()
    listen('a')
    await wait(200)
    server.reachable = 'silent'
    server.sockets[0]!.drop()
    await wait(1_500)
    expect(tries()).toBe(2)
    server.reachable = 'yes'
    link.request()('answered')
    await wait(400)
    expect(tries()).toBe(3)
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

describe('@@@probe: the socket\'s turn while the link is not up', () => {
  /** Stood, then a break while somebody waits; the probe already answered once when `known`. */
  async function broken(known: boolean) {
    const started = start()
    started.link.waitsWhile(() => true)
    started.listen('a')
    await wait(500)
    if (known) {
      server.reachable = 'refuses'
      server.sockets.at(-1)!.drop()
      await wait(10_000)
      server.reachable = 'yes'
      server.blocksSockets = true // only a probe can answer
      await wait(5_000)
      server.blocksSockets = false
      await wait(11_000)
      expect(started.channels.stands('a')).toBe(true)
    }
    server.reachable = 'refuses'
    server.sockets.at(-1)!.drop()
    return { ...started, sockets: server.sockets.length, probes: server.probes, backs: started.back.mock.calls.length }
  }
  /** From the network's return until the link is up again, and until the socket stands. */
  async function back(link: { state: () => string }, stands: () => boolean) {
    server.reachable = 'yes'
    const from = Date.now()
    while (link.state() !== 'up') await wait(10)
    const up = Date.now() - from
    while (!stands()) await wait(10)
    return [up, Date.now() - from]
  }

  // One turn: 2 s at the longest for the first 2 minutes of a break that somebody waits for, then 10 s (@@@waited-for).
  it.each([[30_000, 2_050], [90_000, 2_050], [180_000, 10_050]])('known: a break of %i ms is tried by probes alone, and back within one turn (%i ms)', async (ms, turn) => {
    const { link, channels, sockets, probes, back: told, backs } = await broken(true)
    await wait(ms)
    expect(server.sockets.length).toBe(sockets)
    expect(server.probes - probes).toBeGreaterThan(Math.min(ms, 120_000) / 2_100)
    expect(link.state()).toBe('down')
    const [up, stood] = await back(link, () => channels.stands('a'))
    expect(up).toBeLessThanOrEqual(turn)
    expect(stood - up).toBeLessThanOrEqual(100)
    expect(told.mock.calls.length - backs).toBe(1)
  })

  it('never answered in this document: probe and socket by turns, either brings it back', async () => {
    const { link, channels, sockets, probes } = await broken(false)
    await wait(60_000)
    const tried = [server.sockets.length - sockets, server.probes - probes]
    expect(Math.abs(tried[0]! - tried[1]!)).toBeLessThanOrEqual(1)
    const [up] = await back(link, () => channels.stands('a'))
    expect(up).toBeLessThanOrEqual(2_050)
  })

  it('a backend without that address: the probe never answers, the turns stay shared, the socket brings it back', async () => {
    server.health = 'absent'
    const { link, channels, sockets, probes } = await broken(true)
    await wait(60_000)
    expect(server.sockets.length - sockets).toBeGreaterThan(10)
    expect(Math.abs((server.sockets.length - sockets) - (server.probes - probes))).toBeLessThanOrEqual(1)
    const [, stood] = await back(link, () => channels.stands('a'))
    expect(stood).toBeLessThanOrEqual(4_100)
  })

  it('a backend that wants a key for it: its 401 is an answer, and the link is back', async () => {
    server.health = 'key'
    const { link, channels, sockets } = await broken(true)
    await wait(30_000)
    expect(server.sockets.length).toBe(sockets)
    const [up] = await back(link, () => channels.stands('a'))
    expect(up).toBeLessThanOrEqual(2_050)
  })

  it('a network that lets no WebSocket through: back once, then the socket on its clock, never back again', async () => {
    const { link, channels, back: told, backs, sockets } = await broken(true)
    server.reachable = 'yes'
    server.blocksSockets = true
    await wait(180_000)
    expect([link.state(), channels.stands('a'), told.mock.calls.length - backs]).toEqual(['up', false, 1])
    expect(server.sockets.length - sockets).toBeGreaterThan(10)
    server.blocksSockets = false
    await wait(10_100)
    expect([channels.stands('a'), told.mock.calls.length - backs]).toEqual([true, 1])
  })

  it('offline by the OS and a dead network: a probe each turn, 2 s for 2 minutes then 10 s, no socket, back only once it answers (统筹 12-12)', async () => {
    const { link, channels, sockets, back: told, backs } = await broken(true)
    link.os(false)
    const at: number[] = [], until = Date.now() + 180_000
    for (let seen = server.probes; Date.now() < until;) {
      await wait(10)
      if (server.probes > seen) { seen = server.probes; at.push(Date.now()) }
    }
    expect(at.length).toBeGreaterThan(60)
    const gaps = at.slice(1).map((time, i) => [at[i]! - at[0]!, time - at[i]!] as const)
    expect(Math.max(...gaps.filter(([from]) => from < 115_000).map(([, gap]) => gap))).toBeLessThanOrEqual(2_050)
    const late = gaps.filter(([from]) => from > 130_000).map(([, gap]) => gap)
    expect(Math.min(...late)).toBeGreaterThan(9_900)
    expect(Math.max(...late)).toBeLessThan(10_100)
    expect([server.sockets.length - sockets, told.mock.calls.length - backs, link.state()]).toEqual([0, 0, 'down'])
    server.reachable = 'yes'
    await wait(10_200)
    expect([channels.stands('a'), told.mock.calls.length - backs]).toEqual([true, 1])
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

describe('a heartbeat answered on the open socket is an answer (冷审 12-12)', () => {
  it('offline by the OS and never online again, the socket healthy: its next answered heartbeat brings the link back, once', async () => {
    const { listen, link, back } = start()
    listen('a')
    await wait(300)
    link.os(false)
    expect(link.state()).toBe('down')
    await wait(120_000)
    expect([link.state(), back.mock.calls.length, server.sockets.length, server.probes]).toEqual(['up', 1, 1, 0])
    expect(beats()).toBeGreaterThanOrEqual(2)
  })

  it('the link up all along: heartbeats answered change nothing', async () => {
    const { listen, link, back, settled } = start()
    listen('a')
    await wait(300)
    const before = { settled: settled.length, frames: server.sockets[0]!.frames.length - beats() }
    await wait(120_000)
    expect([link.state(), back.mock.calls.length, settled.length, server.sockets[0]!.frames.length - beats()]).toEqual(['up', 0, before.settled, before.frames])
  })

  it('a reply to a heartbeat of a connection that is over does not bring the link back', async () => {
    const { listen, link, back } = start()
    listen('a')
    await wait(300)
    const old = server.sockets[0]!
    server.reachable = 'refuses'
    link.os(false)
    old.drop()
    await wait(100)
    const beat = old.frames.findLast(frame => frame.event === 'heartbeat') ?? { ref: '99' }
    old.onmessage?.({ data: JSON.stringify([null, beat.ref, 'phoenix', 'phx_reply', { status: 'ok', response: {} }]) })
    await wait(100)
    expect([link.state(), back.mock.calls.length]).toEqual(['down', 0])
  })
})

describe('a heartbeat answered, then the socket ends (统筹 12-12)', () => {
  /** Standing, the link up, and a heartbeat answered. */
  async function answered() {
    const started = start()
    started.listen('a')
    await wait(300)
    const beatsBefore = beats()
    while (beats() === beatsBefore) await wait(1_000)
    await wait(100)
    return started
  }

  it('closed by the server before the next heartbeat: the link is in doubt (unknown)', async () => {
    const { link } = await answered()
    server.reachable = 'refuses'
    server.sockets.at(-1)!.drop()
    expect(link.state()).toBe('unknown')
  })

  it('a request out across an answered heartbeat, the socket closed, then the request fails: down, as before heartbeats were answers', async () => {
    const { link } = await answered()
    const said = link.request()
    const beatsBefore = beats()
    while (beats() === beatsBefore) await wait(1_000)
    await wait(100)
    server.reachable = 'refuses'
    server.sockets.at(-1)!.drop()
    expect(link.state()).toBe('unknown')
    said('failed')
    expect(link.state()).toBe('down')
  })

  it('dead without a word before the next heartbeat: when that one goes unanswered, the link is in doubt (unknown)', async () => {
    const { link } = await answered()
    const changes: string[] = []
    link.onChange(() => changes.push(link.state()))
    server.cut = true
    server.reachable = 'silent'
    while (changes.length === 0) await wait(1_000)
    expect(changes[0]).toBe('unknown') // the first word on it; the probes after it may find it down
  })
})

describe('while the link is down, joins and leaves wait (冷审 12-12)', () => {
  it('the OS offline over a socket that is open but cut: nothing is said on it; back, what changed meanwhile is said once', async () => {
    const { listen, link, channels } = start()
    listen('a')
    const stopB = listen('b')
    await wait(300)
    const socket = server.sockets[0]!, said = () => socket.frames.filter(frame => frame.event !== 'heartbeat').length
    server.cut = true
    link.os(false)
    const before = said()
    listen('c')
    stopB()
    await wait(500)
    expect(said()).toBe(before)
    server.cut = false
    link.os(true)
    await wait(500)
    const after = socket.frames.slice(before).filter(frame => frame.event !== 'heartbeat').map(frame => `${frame.topic} ${frame.event}`)
    expect(after.sort()).toEqual(['b phx_leave', 'c phx_join'])
    expect([channels.stands('a'), channels.stands('b'), channels.stands('c')]).toEqual([true, false, true])
  })
})

describe('let go while the link is down, then listened to again (统筹 12-12)', () => {
  /** a and b stand; the OS says offline over a socket that is open but cut. */
  async function downWithB() {
    const started = start()
    const heard: unknown[] = []
    started.listen('a')
    const stopB = started.channels.listen('b', 'head', payload => heard.push(payload))
    await wait(300)
    server.cut = true
    started.link.os(false)
    return { ...started, heard, stopB, socket: server.sockets[0]! }
  }

  it('let go and listened to again before the link is back: b stands, joined once more, and hears what is said on it', async () => {
    const { channels, link, heard, stopB, socket } = await downWithB()
    const joinsBefore = socket.frames.filter(frame => frame.event === 'phx_join' && frame.topic === 'b').length
    stopB()
    channels.listen('b', 'head', payload => heard.push(payload))
    await wait(500)
    server.cut = false
    link.os(true)
    await wait(500)
    expect(channels.stands('b')).toBe(true)
    expect(socket.frames.filter(frame => frame.event === 'phx_join' && frame.topic === 'b').length - joinsBefore).toBe(1)
    socket.push('b', 'head', { n: 1 })
    await wait(10)
    expect(heard).toEqual([{ n: 1 }])
  })

  it('let go, listened to, let go again before the link is back: b is not there, and nothing more is said than its leave', async () => {
    const { channels, link, stopB, socket } = await downWithB()
    stopB()
    channels.listen('b', 'head', () => undefined)()
    await wait(500)
    server.cut = false
    const before = socket.frames.length
    link.os(true)
    await wait(500)
    expect(channels.stands('b')).toBe(false)
    expect(socket.frames.slice(before).filter(frame => frame.event !== 'heartbeat').map(frame => `${frame.topic} ${frame.event}`)).toEqual(['b phx_leave'])
  })
})
