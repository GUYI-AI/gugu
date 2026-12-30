// @@@task-web-host / #6264 会话宿主客户端:同一套帧走 WebSocket 或设备连接,宿主见 host-ws/frame-host.ts。
// 懒连接、失败退避;断线的请求直接拒绝。重连时重报事件订阅,session-wire 负责重开端口。
import { noteSubscribeSend, noteSyncFrame, type FrameReceipt } from './timeline-sync-timing'
import type { Unsubscribe } from '@gugu/session-shared'
import type { WireMessage, WireTransport } from '@gugu/session-wire'
import {
  decodeHostWsMessage,
  encodeHostWsMessage,
  HOST_WS_HEARTBEAT_MS,
  HOST_WS_STALE_MS,
  type HostWsClientMessage,
  type HostWsServerMessage,
} from './host-ws-protocol'

export type SessionHostPipe = {
  /** 管道可给心跳使用更短的探活超时。 */
  send(frame: string | Uint8Array, kind?: 'heartbeat', onDispatched?: () => void): void | 'queued'
  close(): void
}

export type SessionHostPipeOpener = ((handlers: {
  onFrame(frame: string | Uint8Array, receipt?: FrameReceipt): void
  /** `handoff`:计划内换线,立即重开,状态记为 switching。 */
  onClose(reason: string, options?: { handoff?: boolean }): void
}) => Promise<SessionHostPipe>) & {
  /** 整个客户端监听宿主上线,包括当前没有管道的退避期间。返回取消监听。 */
  watchPeerRestart?(onRestart: () => void): () => void
}

/** 用户可见的断连文案,本地化由调用方负责。 */
export type SessionHostClientMessages = {
  hostNotConnected: string
  hostConnectionLost: string
  hostUnreachable: string
  hostTooOld: string
  clientTooOld: string
}

const DEFAULT_MESSAGES: SessionHostClientMessages = {
  hostNotConnected: 'Task host is not connected',
  hostConnectionLost: 'Task host connection lost. Reconnecting.',
  hostUnreachable: 'Cannot reach the task host. Make sure it is running, then reload.',
  hostTooOld: 'Gugu on that machine is too old. Update Gugu there.',
  clientTooOld: 'Gugu here is too old for that machine. Update Gugu here.',
}

export type SessionHostBridgeApi = {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  eventSend(channel: string, data: unknown): void
  eventOn(channel: string, cb: (data: unknown) => void): () => void
  getPathForFile(file: File): string
  requestWirePort(channel: string): Promise<void>
}

/** `switching`:计划内换线,界面保持在线,直到新窗口开好或开线失败。 */
export type SessionHostConnectionState = 'connecting' | 'open' | 'switching' | 'closed'

export type SessionHostHello = { protocol: number; appVersion: string | null }

export type SessionHostClient = {
  api: SessionHostBridgeApi
  openWireTransport(channel: string): Promise<WireTransport>
  state(): SessionHostConnectionState
  onStateChange(cb: (state: SessionHostConnectionState) => void): () => void
  hello(): SessionHostHello | null
  connect(): Promise<void>
  reconnectNow(options?: { automatic?: boolean }): void
  /** Opens anew for a different peer: what was asked so far fails, and none of it goes out on the next window. */
  startOver(): void
  close(): void
}

export type SessionHostClientOptions = {
  /** 函数形式在出错时现取,反映当前语言、机器名。 */
  messages?: Partial<SessionHostClientMessages> | (() => Partial<SessionHostClientMessages>)
  staleMs?: number
  /** 默认 Date.now,包含设备深睡时间。 */
  now?: () => number
  /** 只要订了的频道(sub / unsub)。经网络连别的机器时要开,❌ 让整台机器的事件都推过来。 */
  subscribeEvents?: boolean
  /** 客户端心跳间隔;线没有自己的 ping 时要开(设备连接)。0 = 不发。 */
  heartbeatMs?: number
  /** 已确认不可达(含云电脑休眠)时不开线、不发心跳、不退避；变化后恢复原订阅。 */
  isReachable?: () => boolean
  subscribeReachability?: (listener: () => void) => () => void
  /** A version refusal is retried automatically only after this advertised peer version changes. */
  peerVersion?: () => string | null
  retryMaxMs?: number
  deliverPortToPage?: (channel: string, port: MessagePort) => void
  warn?: (message: string, detail?: Record<string, unknown>) => void
  /** 开线失败的原始原因(判「那台机器太旧」这类要看原因的场合)。 */
  onOpenFailed?: (error: unknown) => void
}

// The request left this client, but no outcome was received. A host's own rejection is not this error.
export class SessionHostReplyLost extends Error {
  readonly code = 'unreachable'
}

type Pending = { dispatched?: boolean; resolve: (value: unknown) => void; reject: (error: Error) => void }

type WirePortSink = {
  onMessage: Set<(message: WireMessage) => void>
  onDisconnect: Set<() => void>
}

type SessionHostRuntime = {
  open: SessionHostPipeOpener
  options: SessionHostClientOptions
  failureText: (key: keyof SessionHostClientMessages) => string
  reachable: () => boolean
  peerVersion: () => string | null
  now: () => number
  warn: NonNullable<SessionHostClientOptions['warn']>
  staleMs: number
  frozenMs: number
  heartbeatMs: number
  retryMaxMs: number
  pipe: SessionHostPipe | null
  generation: number
  /** Openings of an earlier generation fail their waiters instead of handing them to the next one (startOver). */
  handOnFrom: number
  lastSeenAt: number
  lastTickAt: number
  watchdog: ReturnType<typeof setInterval> | null
  beat: ReturnType<typeof setInterval> | null
  state: SessionHostConnectionState
  opening: Promise<void> | null
  abandonOpening: (() => void) | null
  lastHello: SessionHostHello | null
  nextId: number
  retryDelay: number
  retryTimer: ReturnType<typeof setTimeout> | null
  disposed: boolean
  unwatchPeer: (() => void) | null
  unwatchReachability: (() => void) | null
  versionRefusal: { version: string | null; error: Error } | null
  pending: Map<number, Pending>
  eventListeners: Map<string, Set<(data: unknown) => void>>
  stateListeners: Set<(state: SessionHostConnectionState) => void>
  awaitingPorts: Map<string, { resolve: (portId: number) => void; reject: (error: Error) => void }>
  pagePorts: Map<number, MessagePort>
  wirePorts: Map<number, WirePortSink>
  directChannels: Set<string>
}

function createSessionHostRuntime(open: SessionHostPipeOpener, options: SessionHostClientOptions): SessionHostRuntime {
  const failureText = (key: keyof SessionHostClientMessages): string => {
    const given = typeof options.messages === 'function' ? options.messages() : options.messages
    return given?.[key] ?? DEFAULT_MESSAGES[key]
  }
  const heartbeatMs = options.heartbeatMs ?? 0
  const now = options.now ?? Date.now
  const warn = options.warn ?? (() => undefined)
  // 宿主一拍没收到帧就关窗;冻住前可能已经过了一个客户端心跳周期。
  const frozenMs = HOST_WS_HEARTBEAT_MS - heartbeatMs
  if (frozenMs <= 0) throw new Error(`[session-host] heartbeatMs ${heartbeatMs} must be shorter than the host beat ${HOST_WS_HEARTBEAT_MS}`)
  return {
    open,
    options,
    failureText,
    reachable: () => options.isReachable?.() ?? true,
    peerVersion: () => options.peerVersion?.() ?? null,
    now: () => now(),
    warn: (message, detail) => warn(message, detail),
    staleMs: options.staleMs ?? HOST_WS_STALE_MS,
    frozenMs,
    heartbeatMs,
    retryMaxMs: options.retryMaxMs ?? 5000,
    pipe: null,
    generation: 0,
    handOnFrom: 0,
    lastSeenAt: 0,
    lastTickAt: 0,
    watchdog: null,
    beat: null,
    state: 'closed',
    opening: null,
    abandonOpening: null,
    lastHello: null,
    nextId: 1,
    retryDelay: 1000,
    retryTimer: null,
    disposed: false,
    unwatchPeer: null,
    unwatchReachability: null,
    versionRefusal: null,
    pending: new Map(),
    eventListeners: new Map(),
    stateListeners: new Set(),
    awaitingPorts: new Map(),
    pagePorts: new Map(),
    wirePorts: new Map(),
    directChannels: new Set(),
  }
}

function refusalUnchanged(runtime: SessionHostRuntime): boolean {
  // Without advertised versions, a later explicit connect can retry.
  if (!runtime.versionRefusal || !runtime.options.peerVersion) return false
  const currentVersion = runtime.peerVersion()
  return currentVersion === null || runtime.versionRefusal.version === currentVersion
}

function setState(runtime: SessionHostRuntime, next: SessionHostConnectionState): void {
  if (runtime.state === next) return
  runtime.state = next
  for (const cb of [...runtime.stateListeners]) cb(next)
}

function send(runtime: SessionHostRuntime, message: HostWsClientMessage, kind?: 'heartbeat', onDispatched?: () => void): void {
  if (!runtime.pipe || runtime.state !== 'open') throw new Error(runtime.failureText('hostNotConnected'))
  const frame = encodeHostWsMessage(message)
  if (kind) runtime.pipe.send(frame, kind)
  else if (onDispatched) {
    if (runtime.pipe.send(frame, undefined, onDispatched) !== 'queued') onDispatched()
  } else runtime.pipe.send(frame)
}

function trySend(runtime: SessionHostRuntime, message: HostWsClientMessage, kind?: 'heartbeat'): void {
  try {
    send(runtime, message, kind)
  } catch {
    /* 断着:重连时订阅会重报 */
  }
}

function sendHeartbeat(runtime: SessionHostRuntime): void {
  // Device links treat a slow heartbeat reply as peer loss. Mark it separately from application traffic.
  if (runtime.pipe && runtime.state === 'open') trySend(runtime, { t: 'hb' }, 'heartbeat')
}

function failAll(runtime: SessionHostRuntime, reason: string): void {
  // Keep the transport failure structured: callers can retry after the host reconnects.
  const unavailable = Object.assign(new Error(reason), { code: 'unreachable' })
  for (const { reject, dispatched } of runtime.pending.values()) {
    reject(dispatched ? new SessionHostReplyLost(reason) : unavailable)
  }
  for (const { reject } of runtime.awaitingPorts.values()) reject(unavailable)
  runtime.pending.clear()
  runtime.awaitingPorts.clear()
  for (const port of runtime.pagePorts.values()) port.close()
  runtime.pagePorts.clear()
  for (const sink of runtime.wirePorts.values()) for (const cb of [...sink.onDisconnect]) cb()
  runtime.wirePorts.clear()
}

function settleHostRequest(runtime: SessionHostRuntime, message: Extract<HostWsServerMessage, { t: 'result' }>): void {
  const entry = runtime.pending.get(message.id)
  if (!entry) return
  runtime.pending.delete(message.id)
  if (message.ok) entry.resolve(message.value)
  else {
    const { message: text, name, code } = message.error
    entry.reject(Object.assign(new Error(text), { name }, code ? { code } : {}))
  }
}

function deliverHostEvent(runtime: SessionHostRuntime, message: Extract<HostWsServerMessage, { t: 'event' }>): void {
  for (const cb of [...(runtime.eventListeners.get(message.channel) ?? [])]) {
    try {
      cb(message.data)
    } catch {
      /* 一个听的人出错不挡别人 */
    }
  }
}

function registerHostPort(runtime: SessionHostRuntime, message: Extract<HostWsServerMessage, { t: 'port' }>): void {
  const waiting = runtime.awaitingPorts.get(message.channel)
  runtime.awaitingPorts.delete(message.channel)
  if (runtime.directChannels.has(message.channel)) {
    runtime.wirePorts.set(message.port, { onMessage: new Set(), onDisconnect: new Set() })
  } else {
    // 和 preload 一样,一端交给页面,另一端转发到宿主。
    const { port1, port2 } = new MessageChannel()
    runtime.pagePorts.set(message.port, port2)
    port2.onmessage = (ev) => {
      try {
        send(runtime, { t: 'pm', port: message.port, msg: ev.data })
      } catch {
        port2.close()
      }
    }
    if (runtime.options.deliverPortToPage) runtime.options.deliverPortToPage(message.channel, port1)
    else port1.close()
  }
  waiting?.resolve(message.port)
}

function deliverHostPortFrame(runtime: SessionHostRuntime, message: Extract<HostWsServerMessage, { t: 'pm' }>): void {
  const sink = runtime.wirePorts.get(message.port)
  if (sink) {
    for (const cb of [...sink.onMessage]) cb(message.msg as WireMessage)
    return
  }
  runtime.pagePorts.get(message.port)?.postMessage(message.msg)
}

function closeHostPort(runtime: SessionHostRuntime, message: Extract<HostWsServerMessage, { t: 'pc' }>): void {
  const sink = runtime.wirePorts.get(message.port)
  runtime.wirePorts.delete(message.port)
  if (sink) for (const cb of [...sink.onDisconnect]) cb()
  const port = runtime.pagePorts.get(message.port)
  runtime.pagePorts.delete(message.port)
  port?.close()
}

function handleHostFrame(runtime: SessionHostRuntime, message: HostWsServerMessage): void {
  switch (message.t) {
    case 'hello':
      runtime.lastHello = { protocol: message.v, appVersion: message.app ?? null }
      return
    case 'hb': return
    case 'result': return settleHostRequest(runtime, message)
    case 'event': return deliverHostEvent(runtime, message)
    case 'port': return registerHostPort(runtime, message)
    case 'pm': return deliverHostPortFrame(runtime, message)
    case 'pc': return closeHostPort(runtime, message)
  }
}

function scheduleRetry(runtime: SessionHostRuntime): void {
  if (runtime.disposed || runtime.retryTimer || !runtime.reachable()) return
  runtime.retryTimer = setTimeout(() => {
    runtime.retryTimer = null
    void connect(runtime).catch(() => undefined)
  }, runtime.retryDelay)
  runtime.retryDelay = Math.min(runtime.retryDelay * 2, runtime.retryMaxMs)
}

function stopTimers(runtime: SessionHostRuntime): void {
  if (runtime.watchdog) clearInterval(runtime.watchdog)
  if (runtime.beat) clearInterval(runtime.beat)
  runtime.watchdog = null
  runtime.beat = null
}

function cancelRetry(runtime: SessionHostRuntime): void {
  if (runtime.retryTimer) clearTimeout(runtime.retryTimer)
  runtime.retryTimer = null
}

function reconnectImmediately(runtime: SessionHostRuntime): void {
  cancelRetry(runtime)
  runtime.retryDelay = 1000
  void connect(runtime).catch(() => undefined)
}

function invalidateOpening(runtime: SessionHostRuntime): void {
  runtime.generation += 1
  runtime.opening = null
  runtime.abandonOpening?.()
  runtime.abandonOpening = null
}

function onClosed(runtime: SessionHostRuntime, gen: number, reason: string, handoff = false): void {
  if (gen !== runtime.generation) return
  // 计划内换线立即重开,避免界面在退避期间显示断线。
  // A planned replacement opens immediately. On 2026-10-27 the 1 s reconnect delay caused a visible flash on each open.
  const switching = handoff && runtime.state === 'open'
  runtime.pipe = null
  stopTimers(runtime)
  invalidateOpening(runtime)
  setState(runtime, switching ? 'switching' : 'closed')
  runtime.warn(switching ? 'session page host switched channel; opening a new window now' : 'session page host connection closed', { reason })
  // Host windows belong to the old channel. Their in-flight calls fail locally and can be retried by their owners.
  failAll(runtime, runtime.failureText('hostConnectionLost'))
  if (switching) reconnectImmediately(runtime)
  else scheduleRetry(runtime)
}

function reopen(runtime: SessionHostRuntime, reason: string): void {
  if (runtime.disposed) return
  if (runtime.state === 'open') {
    const dead = runtime.pipe
    onClosed(runtime, runtime.generation, reason)
    dead?.close()
  } else if (runtime.state === 'connecting' || runtime.state === 'switching') {
    invalidateOpening(runtime)
  }
  reconnectImmediately(runtime)
}

function reconnectNow(runtime: SessionHostRuntime, request?: { automatic?: boolean }): void {
  if (request?.automatic && refusalUnchanged(runtime)) return
  runtime.versionRefusal = null
  reopen(runtime, 'reconnect requested')
}

function startOver(runtime: SessionHostRuntime): void {
  runtime.handOnFrom = runtime.generation + 1
  runtime.versionRefusal = null
  reopen(runtime, 'peer replaced')
}

// @@@open-successor — a superseded opening's waiters follow the next opening to the same peer; after startOver the peer
// is another one, and what they asked was not for it.
function successorOpening(runtime: SessionHostRuntime, gen: number): Promise<void> {
  if (gen >= runtime.handOnFrom) return connect(runtime)
  return Promise.reject(Object.assign(new Error(runtime.failureText('hostConnectionLost')), { code: 'unreachable' }))
}

/**
 * @@@silent-window
 * 用上次真实 tick 量收帧间隔,排除渲染线程阻塞导致的帧积压。
 * 冻住超过 staleMs 要重开,积压的旧帧不能证明窗口还活着。
 * 冻住只超过 frozenMs 时先发心跳,由设备连接的回包或 WebSocket close 判断。
 * 用 Date.now,设备深睡时仍计时。
 */
// Judge silence from the peer heartbeat, not a blocked local event loop. A sleeping client cannot use its own missed watchdog ticks as evidence that the host failed.
function dropIfSilent(runtime: SessionHostRuntime): boolean {
  const t = runtime.now()
  if (runtime.state !== 'open') return false
  const frozen = t - runtime.lastTickAt
  if (frozen <= runtime.staleMs && runtime.lastTickAt - runtime.lastSeenAt <= runtime.staleMs) {
    if (frozen > runtime.frozenMs) sendHeartbeat(runtime)
    return false
  }
  runtime.warn('session page host connection silent too long; reconnecting', { staleMs: runtime.staleMs, frozenForMs: frozen, silentForMs: runtime.lastTickAt - runtime.lastSeenAt })
  reopen(runtime, 'stale')
  return true
}

function stopConnection(runtime: SessionHostRuntime): void {
  cancelRetry(runtime)
  invalidateOpening(runtime)
  stopTimers(runtime)
}

function suspend(runtime: SessionHostRuntime): void {
  stopConnection(runtime)
  const dead = runtime.pipe
  runtime.pipe = null
  setState(runtime, 'closed')
  dead?.close()
  failAll(runtime, runtime.failureText('hostNotConnected'))
}

function connect(runtime: SessionHostRuntime): Promise<void> {
  if (runtime.disposed) return Promise.reject(new Error('[session-host] client disposed'))
  runtime.unwatchReachability ??= runtime.options.subscribeReachability?.(() => {
    if (runtime.disposed) return
    if (!runtime.reachable()) suspend(runtime)
    else if (runtime.state === 'closed') reconnectNow(runtime, { automatic: true })
  }) ?? null
  if (!runtime.reachable()) {
    suspend(runtime)
    return Promise.reject(Object.assign(new Error(runtime.failureText('hostNotConnected')), { code: 'unreachable' }))
  }
  if (refusalUnchanged(runtime)) return Promise.reject(runtime.versionRefusal!.error)
  runtime.versionRefusal = null
  if (runtime.pipe && runtime.state === 'open' && !dropIfSilent(runtime)) return Promise.resolve()
  if (runtime.opening) return runtime.opening
  return beginHostOpening(runtime)
}

function beginHostOpening(runtime: SessionHostRuntime): Promise<void> {
  // taskhost.ready can identify a restart before the device advertises a version.
  const { open } = runtime
  runtime.unwatchPeer ??= open.watchPeerRestart?.(() => reconnectNow(runtime, { automatic: runtime.peerVersion() !== null })) ?? null
  // Keep the channel in switching until replacement opens. A connecting state would make the UI report a reconnect.
  if (runtime.state !== 'switching') setState(runtime, 'connecting')
  const attemptPeerVersion = runtime.peerVersion()
  const gen = ++runtime.generation
  const abandoned = new Promise<never>((_resolve, reject) => {
    runtime.abandonOpening = () => reject(new Error('[session-host] opening replaced or closed'))
  })
  const attempt = open({
    onFrame: (frame, receipt) => {
      if (gen !== runtime.generation) return
      runtime.lastSeenAt = runtime.now()
      const decoded = decodeHostWsMessage(frame)
      if (decoded) {
        noteSyncFrame(decoded as HostWsServerMessage, receipt)
        handleHostFrame(runtime, decoded as HostWsServerMessage)
      }
    },
    onClose: (reason, closeOptions) => onClosed(runtime, gen, reason, closeOptions?.handoff === true),
  }).then((opened) => {
    // The obsolete opener still owns disposal of a late pipe.
    if (gen !== runtime.generation || runtime.disposed) {
      opened.close()
      throw new Error('[session-host] obsolete opening')
    }
    return opened
  })
  runtime.opening = Promise.race([attempt, abandoned]).then(
    (opened) => finishHostOpening(runtime, gen, opened),
    (error: unknown) => failHostOpening(runtime, gen, attemptPeerVersion, error),
  )
  return runtime.opening
}

function finishHostOpening(runtime: SessionHostRuntime, gen: number, opened: SessionHostPipe): Promise<void> | void {
  if (gen !== runtime.generation || runtime.disposed) {
    // A superseded attempt waits for its successor instead of telling the caller the host is unreachable.
    opened.close()
    return successorOpening(runtime, gen)
  }
  runtime.pipe = opened
  runtime.retryDelay = 1000
  runtime.lastSeenAt = runtime.now()
  runtime.lastTickAt = runtime.lastSeenAt
  stopTimers(runtime)
  // 先判再记这一拍,这样刚醒来时仍能看到冻住的时段。
  runtime.watchdog = setInterval(() => {
    if (gen === runtime.generation && !dropIfSilent(runtime)) runtime.lastTickAt = runtime.now()
  }, Math.max(1000, Math.floor(Math.min(runtime.staleMs, runtime.frozenMs) / 4)))
  if (runtime.heartbeatMs > 0) runtime.beat = setInterval(() => sendHeartbeat(runtime), runtime.heartbeatMs)
  setState(runtime, 'open')
  runtime.opening = null
  runtime.abandonOpening = null
  if (runtime.options.subscribeEvents) {
    for (const channel of runtime.eventListeners.keys()) trySend(runtime, { t: 'sub', channel })
  }
}

function failHostOpening(runtime: SessionHostRuntime, gen: number, attemptPeerVersion: string | null, error: unknown): Promise<void> {
  const code = (error as { code?: unknown } | null)?.code
  // Refusals persist until a peer version changes; retrying the same endpoints cannot fix the protocol.
  const versionMessage = code === 'server_outdated' ? 'hostTooOld' : code === 'client_outdated' ? 'clientTooOld' : null
  // @@@open-abandoned:频道重订或宿主重启时立即重新开线,等待者跟上新开线。
  if (!runtime.disposed && (gen !== runtime.generation || code === 'channel_resubscribed' || code === 'host_restarted')) {
    if (gen === runtime.generation) {
      runtime.generation += 1
      runtime.opening = null
      runtime.warn('session page host open abandoned; reopening now', { code })
    }
    return successorOpening(runtime, gen)
  }
  if (gen === runtime.generation) {
    runtime.generation += 1
    runtime.opening = null
    runtime.abandonOpening = null
    if (versionMessage) {
      runtime.versionRefusal = {
        version: attemptPeerVersion,
        error: Object.assign(new Error(runtime.failureText(versionMessage)), { code }),
      }
    }
    setState(runtime, 'closed')
    // 已知离线时停在 closed,由可达性变化恢复。
    if (code !== 'unreachable') {
      runtime.warn('cannot reach the session page host', { error: String(error) })
      runtime.options.onOpenFailed?.(error)
      if (!versionMessage) scheduleRetry(runtime)
    }
  }
  // 原文只进日志;调用方按原因码选择文案。
  const text = runtime.failureText(versionMessage ?? 'hostUnreachable')
  throw Object.assign(new Error(text), typeof code === 'string' ? { code } : {})
}

async function invoke(runtime: SessionHostRuntime, channel: string, ...args: unknown[]): Promise<unknown> {
  await connect(runtime)
  return new Promise((resolve, reject) => {
    const id = runtime.nextId++
    const entry: Pending = { resolve, reject }
    runtime.pending.set(id, entry)
    try {
      if (channel === 'sessionTimeline.sessionSubscribe') noteSubscribeSend(args[0])
      send(runtime, { t: 'invoke', id, channel, args }, undefined, () => { entry.dispatched = true })
    } catch (error) {
      runtime.pending.delete(id)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

async function requestPort(runtime: SessionHostRuntime, channel: string): Promise<number> {
  await connect(runtime)
  const portChannel = `${channel}:port`
  return new Promise<number>((resolve, reject) => {
    runtime.awaitingPorts.set(portChannel, { resolve, reject })
    invoke(runtime, `${channel}:connect`).catch((error: unknown) => {
      runtime.awaitingPorts.delete(portChannel)
      reject(error instanceof Error ? error : new Error(String(error)))
    })
  })
}

function createSessionHostApi(runtime: SessionHostRuntime): SessionHostBridgeApi {
  return {
    invoke: (channel, ...args) => invoke(runtime, channel, ...args),
    eventSend: (channel, data) => {
      void connect(runtime)
        .then(() => send(runtime, { t: 'send', channel, data }))
        .catch(() => undefined)
    },
    eventOn: (channel, cb) => {
      let set = runtime.eventListeners.get(channel)
      if (!set) {
        runtime.eventListeners.set(channel, (set = new Set()))
        if (runtime.options.subscribeEvents) {
          if (runtime.state === 'open') trySend(runtime, { t: 'sub', channel })
          else void connect(runtime).catch(() => undefined)
        }
      }
      set.add(cb)
      return () => {
        const current = runtime.eventListeners.get(channel)
        if (!current?.delete(cb) || current.size > 0) return
        runtime.eventListeners.delete(channel)
        if (runtime.options.subscribeEvents) trySend(runtime, { t: 'unsub', channel })
      }
    },
    getPathForFile: () => '',
    requestWirePort: (channel) => requestPort(runtime, channel).then(() => undefined),
  }
}

function listen<T>(listeners: Set<T>, callback: T): Unsubscribe {
  listeners.add(callback)
  return () => listeners.delete(callback)
}

async function openWireTransport(runtime: SessionHostRuntime, channel: string): Promise<WireTransport> {
  runtime.directChannels.add(`${channel}:port`)
  const portId = await requestPort(runtime, channel)
  const sink = runtime.wirePorts.get(portId)
  if (!sink) throw new Error(runtime.failureText('hostConnectionLost'))
  let closed = false
  return {
    post(message) {
      if (closed || !runtime.wirePorts.has(portId)) throw new Error(runtime.failureText('hostConnectionLost'))
      send(runtime, { t: 'pm', port: portId, msg: message })
    },
    onMessage: (cb) => listen(sink.onMessage, cb),
    onDisconnect: (cb) => listen(sink.onDisconnect, cb),
    close() {
      if (closed) return
      closed = true
      if (runtime.wirePorts.delete(portId)) trySend(runtime, { t: 'pc', port: portId })
    },
  }
}

function closeSessionHost(runtime: SessionHostRuntime): void {
  runtime.disposed = true
  const { unwatchPeer, unwatchReachability } = runtime
  unwatchPeer?.()
  runtime.unwatchPeer = null
  unwatchReachability?.()
  runtime.unwatchReachability = null
  stopConnection(runtime)
  runtime.pipe?.close()
  runtime.pipe = null
  setState(runtime, 'closed')
  failAll(runtime, '[session-host] client closed')
}

export function createSessionHostClient(open: SessionHostPipeOpener, options: SessionHostClientOptions = {}): SessionHostClient {
  const runtime = createSessionHostRuntime(open, options)
  return {
    api: createSessionHostApi(runtime),
    openWireTransport: (channel) => openWireTransport(runtime, channel),
    state: () => runtime.state,
    onStateChange: (cb) => listen(runtime.stateListeners, cb),
    hello: () => runtime.lastHello,
    connect: () => connect(runtime),
    reconnectNow: (request) => reconnectNow(runtime, request),
    startOver: () => startOver(runtime),
    close: () => closeSessionHost(runtime),
  }
}

/** 设备连接每半拍发心跳,避免同拍的相位漂移让宿主漏掉整拍。 */
// 设备连接没有自己的 ping。同频时相位漂移可让宿主整拍收不到心跳、误关活窗口；半拍留出余量。
export const SESSION_HOST_CLIENT_HEARTBEAT_MS = HOST_WS_HEARTBEAT_MS / 2
