import { vi } from 'vitest'

/**
 * A realtime server in this process, for the real realtime client (`transport: FakeSocket`): each socket's frames, in order, and
 * what it answers. `resetServer` before each test, under fake timers. The same server answers the link's probe (`@@@probe`,
 * `probe`, and `fetch` of `/auth/v1/health` for the document's own connection) as its sockets fare.
 */
type Frame = { topic: string; event: string; payload: Record<string, unknown>; joinRef: string | null; ref: string | null }
export const server = {
  /** New sockets: opened and served, closed at once, or left hanging. */
  reachable: 'yes' as 'yes' | 'refuses' | 'silent',
  latency: 20,
  refused: new Set<string>(),
  /** Nothing of a live socket arrives any more, and its close is never confirmed. */
  cut: false,
  /** Takes joins and answers none, heartbeats as ever. */
  mute: false,
  /** Closes a socket as soon as it asks to join. */
  dropsJoins: false,
  sockets: [] as FakeSocket[],
  inFlight: 0, peak: 0,
  /** What the probe's address answers when it is reached: 200; 401, a backend that wants a key for it; none at all, a
   * backend without it and without CORS headers on its 404, which fails in a page as a dead network does. */
  health: 'ok' as 'ok' | 'key' | 'absent',
  /** A network that lets HTTP through and no WebSocket: new sockets are refused, the probe is answered. */
  blocksSockets: false,
  probes: 0,
}
/** The socket's turns: sockets and probes. */
export const tries = (): number => server.sockets.length + server.probes

/**
 * Answered when a socket would open; refused as it would be; nothing while the network swallows. Like a socket, by the
 * server as it is when the probe is asked: one asked while it refused is refused, even if it comes back meanwhile.
 */
export function probe(signal: AbortSignal): Promise<Response> {
  server.probes += 1
  const refused = server.reachable === 'refuses' || server.health === 'absent'
  const status = server.health === 'key' ? 401 : 200
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    if (server.reachable === 'silent' || server.cut) return
    setTimeout(() => {
      if (refused) reject(new TypeError('Failed to fetch'))
      else resolve(new Response(null, { status }))
    }, server.latency)
  })
}

const network = globalThis.fetch
const fetchWithProbe = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
  /\/auth\/v1\/health$/.test(input instanceof Request ? input.url : String(input)) ? probe(init?.signal ?? new AbortController().signal) : network(input, init)
export class FakeSocket {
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
    const opens = server.reachable === 'yes' && !server.blocksSockets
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
    if (event === 'phx_join' && server.mute) return
    const refused = event === 'phx_join' && server.refused.has(topic.replace('realtime:', ''))
    setTimeout(() => {
      if (event === 'phx_join') server.inFlight -= 1
      this.say(joinRef, ref, topic, 'phx_reply', refused ? { status: 'error', response: { reason: 'Unauthorized' } } : { status: 'ok', response: {} })
    }, server.latency)
  }
  say(joinRef: string | null, ref: string | null, topic: string, event: string, payload: unknown) {
    if (this.readyState === 1 && !server.cut) this.onmessage?.({ data: JSON.stringify([joinRef, ref, topic, event, payload]) })
  }
  /** Asked to join it, after it last left. */
  joined(topic: string): boolean {
    return this.frames.findLast(frame => frame.topic === topic && (frame.event === 'phx_join' || frame.event === 'phx_leave'))?.event === 'phx_join'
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
export const resetServer = (): void => {
  vi.useFakeTimers()
  Object.assign(server, { reachable: 'yes', latency: 20, refused: new Set(), cut: false, mute: false, dropsJoins: false, sockets: [], inFlight: 0, peak: 0, health: 'ok', blocksSockets: false, probes: 0 })
  vi.stubGlobal('fetch', fetchWithProbe)
}
