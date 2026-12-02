// @@@task-web-host / #6264 会话页宿主协议的客户端一侧,与「帧怎么过线」无关(照 VS Code Agent Host:
// 本机走进程内 IPC,远端走同一套帧)。承载 preload 那五个方法里要过线的四个:
//   invoke(channel, ...args) → result   eventSend(channel, data)   eventOn(channel)   wire 端口
// 线有两种:浏览器形态的 WebSocket(src/lib/session-host-ws-client.ts)、别的机器的设备连接
// (SSH / 咕咕云,由咕咕壳经 remote-hosts 桥给)。宿主一侧见 electron/session/main/host-ws/frame-host.ts。
//
// 连接策略:首次调用时懒连;断线后 invoke 直接拒绝(不静默排队——排队会让界面看起来「卡住」),
// 按退避重连;重连成功后 eventOn 的订阅仍在(订阅是本地表,线上的订阅重报一遍),wire 端口由 session-wire 的
// reconnecting 传输重开。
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

/** 一条接上了的线。send 在线已断时抛错。 */
export type SessionHostPipe = {
  /** `heartbeat` = 这一帧只是心跳:管道可以按「探活」对待它(例如等应答等得更短),❌ 当成要办的事。 */
  send(frame: string | Uint8Array, kind?: 'heartbeat'): void
  close(): void
}

/** 开一条线:接上了才 resolve;之后收到的帧与断开经 handlers 报回来。 */
export type SessionHostPipeOpener = ((handlers: {
  onFrame(frame: string | Uint8Array): void
  /** `handoff`:计划内换线(这条窗口所在的频道换到了另一条通道上),❌ 断线 —— 客户端当场开新窗口,状态记成 switching。 */
  onClose(reason: string, options?: { handoff?: boolean }): void
}) => Promise<SessionHostPipe>) & {
  /**
   * 听「那台机器上的宿主刚(重新)起来了」。挂在客户端「想连着它」的整段上(开线中、退避等着、窗口开着),❌ 挂在某一条管道上 ——
   * 宿主起来那一刻,客户端多半正停在「上一次开线超时了、下一拍还没到」的空档里,那时没有管道。返回取消听。
   */
  watchPeerRestart?(onRestart: () => void): () => void
}

/** 用户可见的三句断连文案(由调用方注入本地化文案;传输层不认 i18n)。 */
export type SessionHostClientMessages = {
  hostNotConnected: string
  hostConnectionLost: string
  hostUnreachable: string
  /** 开线被拒:那台机器上的咕咕太旧(`server_outdated`)。 */
  hostTooOld: string
  /** 开线被拒:这一端的咕咕对那台机器太旧(`client_outdated`)。 */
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

/**
 * `switching`:计划内换线(开机时到那台机器的频道从咕咕云换到设备连接):旧窗口随旧频道关了、新窗口正在开。
 * 这不是断线 —— 界面照「通着」画(machine-clients),新窗口开好就回到 open;开不成才落到 closed。
 */
export type SessionHostConnectionState = 'connecting' | 'open' | 'switching' | 'closed'

export type SessionHostHello = { protocol: number; appVersion: string | null }

export type SessionHostClient = {
  api: SessionHostBridgeApi
  /** 直接拿一条 wire 传输(不经 window.postMessage 交端口;别的机器用它,可断线重开)。 */
  openWireTransport(channel: string): Promise<WireTransport>
  state(): SessionHostConnectionState
  onStateChange(cb: (state: SessionHostConnectionState) => void): () => void
  /** 最近一次接上时宿主报的版本;还没接上过 = null。 */
  hello(): SessionHostHello | null
  connect(): Promise<void>
  /** 别等退避了,现在就再连一次(那台机器刚上线 / 刚登上)。 */
  reconnectNow(options?: { automatic?: boolean }): void
  close(): void
}

export type SessionHostClientOptions = {
  /** 连不上 / 断了时抛出去的那几句话;给函数 = 每次抛的时候现取(界面语言、机器名可能变了)。 */
  messages?: Partial<SessionHostClientMessages> | (() => Partial<SessionHostClientMessages>)
  /** 超过这么久一帧都没收到 = 线已死(宿主每拍都发 hb)。 */
  staleMs?: number
  /** 量「多久没收到帧」的钟;单测注入。默认 Date.now:设备深睡时它照走,宿主那边的钟也照走。 */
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
  /** 重连退避上限。 */
  retryMaxMs?: number
  /** 宿主为某个 wire channel 宣告了端口、又没人经 openWireTransport 等它时:交给页面(浏览器形态)。 */
  deliverPortToPage?: (channel: string, port: MessagePort) => void
  warn?: (message: string, detail?: Record<string, unknown>) => void
  /** 开线失败的原始原因(判「那台机器太旧」这类要看原因的场合)。 */
  onOpenFailed?: (error: unknown) => void
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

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
  const staleMs = options.staleMs ?? HOST_WS_STALE_MS
  const now = options.now ?? Date.now
  const heartbeatMs = options.heartbeatMs ?? 0
  // 这边被冻住多久宿主就可能已经关窗:宿主一整拍(HOST_WS_HEARTBEAT_MS)没收到这边任何东西就关。冻住之前这边最后一次
  // 发东西最早在「一个心跳周期」之前(WebSocket 路由浏览器即时回 pong,算 0),所以这边冻住超过 一拍 − 心跳周期 时,
  // 宿主可能已经数满一整拍了。可能 ≠ 已经:到这个数只探活,由管道裁决(见 @@@silent-window)。
  const frozenMs = HOST_WS_HEARTBEAT_MS - heartbeatMs
  if (frozenMs <= 0) throw new Error(`[session-host] heartbeatMs ${heartbeatMs} must be shorter than the host beat ${HOST_WS_HEARTBEAT_MS}`)
  const retryMaxMs = options.retryMaxMs ?? 5000
  const warn = options.warn ?? (() => undefined)
  return {
    open,
    options,
    failureText,
    reachable: () => options.isReachable?.() ?? true,
    peerVersion: () => options.peerVersion?.() ?? null,
    now: () => now(),
    warn: (message, detail) => warn(message, detail),
    staleMs,
    frozenMs,
    heartbeatMs,
    retryMaxMs,
    pipe: null,
    generation: 0,
    lastSeenAt: 0,
    // The last real watchdog tick remains unchanged while the renderer is frozen.
    lastTickAt: 0,
    watchdog: null,
    beat: null,
    state: 'closed',
    opening: null,
    // Abandon the physical opening so its callers can follow the replacement.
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
  // Without a version source (for example the browser WebSocket adapter), a
  // later explicit connect is the only available signal that the peer changed.
  if (!runtime.versionRefusal || !runtime.options.peerVersion) return false
  const currentVersion = runtime.peerVersion()
  return currentVersion === null || runtime.versionRefusal.version === currentVersion
}

function setState(runtime: SessionHostRuntime, next: SessionHostConnectionState): void {
  if (runtime.state === next) return
  runtime.state = next
  for (const cb of [...runtime.stateListeners]) cb(next)
}

function send(runtime: SessionHostRuntime, message: HostWsClientMessage): void {
  if (!runtime.pipe || runtime.state !== 'open') throw new Error(runtime.failureText('hostNotConnected'))
  runtime.pipe.send(encodeHostWsMessage(message))
}

function trySend(runtime: SessionHostRuntime, message: HostWsClientMessage): void {
  try {
    send(runtime, message)
  } catch {
    /* 断着:重连时订阅会重报 */
  }
}

// 心跳标明是心跳:管道据此把它当探活(设备连接上那一问回得慢 = 对面没了,见 remoteSessionHost)。
function sendHeartbeat(runtime: SessionHostRuntime): void {
  if (!runtime.pipe || runtime.state !== 'open') return
  try {
    runtime.pipe.send(encodeHostWsMessage({ t: 'hb' }), 'heartbeat')
  } catch {
    /* 断着:重连之后照常 */
  }
}

function failAll(runtime: SessionHostRuntime, reason: string): void {
  // Keep the transport failure structured: callers can retry after the host reconnects.
  const disconnected = () => Object.assign(new Error(reason), { code: 'unreachable' })
  for (const { reject } of runtime.pending.values()) reject(disconnected())
  runtime.pending.clear()
  for (const { reject } of runtime.awaitingPorts.values()) reject(disconnected())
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
    const error = new Error(message.error.message)
    error.name = message.error.name
    if (message.error.code) Object.assign(error, { code: message.error.code })
    entry.reject(error)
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
    // 与 preload 的 window.postMessage({kind: '<ch>:port'}, '*', [port]) 同构:一头交给页面,另一头泵到线上。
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
    default: return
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

function onClosed(runtime: SessionHostRuntime, gen: number, reason: string, handoff = false): void {
  if (gen !== runtime.generation) return
  // 开着的窗口因为计划内换线而关:当场开新的那条(❌ 等 1 s 退避),这一段 ❌ 记成断线(2026-10-27「每次打开都闪一下」)。
  const switching = handoff && runtime.state === 'open'
  runtime.generation += 1
  runtime.pipe = null
  stopTimers(runtime)
  runtime.opening = null
  runtime.abandonOpening?.()
  runtime.abandonOpening = null
  setState(runtime, switching ? 'switching' : 'closed')
  // 原因进日志,用户文案只留下一步(user-copy-leak 棘轮)。
  runtime.warn(switching ? 'session page host switched channel; opening a new window now' : 'session page host connection closed', { reason })
  // 旧窗口上在途的问随它一起没了(窗口不能跨频道搬,宿主那头按频道记窗口):照旧当场失败,由各自的调用方重来。
  failAll(runtime, runtime.failureText('hostConnectionLost'))
  if (!switching) {
    scheduleRetry(runtime)
    return
  }
  if (runtime.retryTimer) clearTimeout(runtime.retryTimer)
  runtime.retryTimer = null
  runtime.retryDelay = 1000
  void connect(runtime).catch(() => undefined)
}

function reopen(runtime: SessionHostRuntime, reason: string): void {
  if (runtime.disposed) return
  // 开着的线也照样扔掉重开:对面换过版(咕咕 server 换版时什么也不说),这条线已经死了,下一拍心跳才知道
  if (runtime.state === 'open') {
    const dead = runtime.pipe
    onClosed(runtime, runtime.generation, reason)
    dead?.close()
  } else if (runtime.state === 'connecting' || runtime.state === 'switching') {
    // 在路上的那一次作废:等它的调用方当场跟随新线,迟到的回包只负责清理。
    runtime.generation += 1
    runtime.opening = null
    runtime.abandonOpening?.()
    runtime.abandonOpening = null
  }
  if (runtime.retryTimer) clearTimeout(runtime.retryTimer)
  runtime.retryTimer = null
  runtime.retryDelay = 1000
  void connect(runtime).catch(() => undefined)
}

function reconnectNow(runtime: SessionHostRuntime, request?: { automatic?: boolean }): void {
  if (request?.automatic && refusalUnchanged(runtime)) return
  runtime.versionRefusal = null
  reopen(runtime, 'reconnect requested')
}

/**
 * @@@silent-window - 窗口多半已死的判据,看门狗按拍判、发问前当场判,都走这里。只认对面的证据,❌ 把「这边自己忙」当成对面静默:
 *  · 收帧:宿主每拍都发 hb,这边**醒着**的时候两拍(staleMs)一帧都没收到 = 线被中间设备掐死了。量到看门狗上一次真跑到的
 *    那一刻为止:那之后这边可能一直被占着,对面发来的帧还排在队里没处理(2026-11-12 Chole:长回复把渲染进程占了约 20 s,
 *    醒来那一拍把六台机器的窗口全判死,宿主那边一个都没关 —— 宿主日志只有 client close,没有 heartbeat lost)。
 *  · 这边被冻住(看门狗停着)的那一段:
 *    - 超过 staleMs:这边至少两拍什么都没发,宿主按它的关窗规矩(一整拍没收到就关)已经关了窗,先重开,
 *      ❌ 拿醒来时缓着的旧帧当活着(安卓实测:冻 60 s,问被拒成「连不上」)。
 *    - 超过 frozenMs 但不到 staleMs:宿主**可能**关了,也可能没关。当场发一次心跳探活,由管道裁决(设备连接上那一问有应答,
 *      窗口被关了宿主回 frame rejected、管道当场关;WebSocket 被关了有 close)。❌ 自己猜死,把好好的窗口和在途的事一起扔掉。
 * 钟用 Date.now:设备深睡时它照走,与宿主那边的钟一致。
 */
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

function suspend(runtime: SessionHostRuntime): void {
  runtime.generation += 1
  if (runtime.retryTimer) clearTimeout(runtime.retryTimer)
  runtime.retryTimer = null
  stopTimers(runtime)
  const dead = runtime.pipe
  runtime.pipe = null
  runtime.opening = null
  runtime.abandonOpening?.()
  runtime.abandonOpening = null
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
  const { open } = runtime
  // A real taskhost.ready is evidence of a new host even when its device
  // directory has not published an app version yet. Ordinary heartbeats are not.
  runtime.unwatchPeer ??= open.watchPeerRestart?.(() => reconnectNow(runtime, { automatic: runtime.peerVersion() !== null })) ?? null
  // 换线中开的那一条:开好之前照旧是 switching(❌ 掉回 connecting,界面会读成重连)。
  if (runtime.state !== 'switching') setState(runtime, 'connecting')
  const attemptPeerVersion = runtime.peerVersion()
  const gen = ++runtime.generation
  const abandoned = new Promise<never>((_resolve, reject) => {
    runtime.abandonOpening = () => reject(new Error('[session-host] opening replaced or closed'))
  })
  const attempt = open({
    onFrame: (frame) => {
      if (gen !== runtime.generation) return
      runtime.lastSeenAt = runtime.now()
      const decoded = decodeHostWsMessage(frame)
      if (decoded) handleHostFrame(runtime, decoded as HostWsServerMessage)
    },
    onClose: (reason, closeOptions) => onClosed(runtime, gen, reason, closeOptions?.handoff === true),
  }).then((opened) => {
    // race 已经把等待者交给新线,旧 opener 仍可能迟到成功。这里拥有那条管道的清理。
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
    // 这一次已被后来的一次取代:等它的调用方接着等现在那一次,❌ 拿一句「连不上」(disposed 时 connect 自己拒)
    opened.close()
    return connect(runtime)
  }
  runtime.pipe = opened
  runtime.retryDelay = 1000
  runtime.lastSeenAt = runtime.now()
  runtime.lastTickAt = runtime.lastSeenAt
  stopTimers(runtime)
  // 看门狗:线被中间设备掐死而这边还不知道时,按拍发现(判据见 dropIfSilent)。
  // 先判、再记这一拍:冻住醒来的那一拍要先看见这段空白。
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
  // @@@open-abandoned - 开线器放弃了这一问(频道重订上 / 宿主刚起来,见 remoteSessionHost)或它已被后来的一次取代:
  // 这是「正在重连」,❌ 是「连不上」。当场再开(❌ 等退避),等着的调用方接着等新的那次;
  // 只有真的开不成(超时、被拒)才落到下面,说「连不上」。
  if (!runtime.disposed && (gen !== runtime.generation || code === 'channel_resubscribed' || code === 'host_restarted')) {
    if (gen === runtime.generation) {
      runtime.generation += 1
      runtime.opening = null
      runtime.warn('session page host open abandoned; reopening now', { code })
    }
    return connect(runtime)
  }
  if (gen === runtime.generation) {
    runtime.generation += 1
    runtime.opening = null
    runtime.abandonOpening = null
    if (code === 'client_outdated' || code === 'server_outdated') {
      runtime.versionRefusal = {
        version: attemptPeerVersion,
        error: Object.assign(new Error(code === 'server_outdated' ? runtime.failureText('hostTooOld') : runtime.failureText('clientTooOld')), { code }),
      }
    }
    setState(runtime, 'closed')
    // 开线器说那台机器此刻够不着(离线):这就是离线,❌ 记成「连不上」、❌ 退避空转 —— 停在 closed,
    // 它回来时由调用方 reconnectNow;有人要用它时再 connect 一次(当场又说够不着,不出网)。
    if (code !== 'unreachable') {
      runtime.warn('cannot reach the session page host', { error: String(error) })
      runtime.options.onOpenFailed?.(error)
      // A protocol mismatch needs an upgraded endpoint; retrying the same versions cannot repair it.
      if (code !== 'client_outdated' && code !== 'server_outdated') scheduleRetry(runtime)
    }
  }
  // 开线失败的原因码(那台机器的咕咕 server 太旧 / SSH 要先登录……)带给调用方,界面按码说人话;原文只进日志。
  // 版本错位说清是哪一边旧(两边各报协议,见 taskhost.open);别的失败一律「连不上」。
  const text = code === 'server_outdated' ? runtime.failureText('hostTooOld') : code === 'client_outdated' ? runtime.failureText('clientTooOld') : runtime.failureText('hostUnreachable')
  throw Object.assign(new Error(text), typeof code === 'string' ? { code } : {})
}

async function requestPort(runtime: SessionHostRuntime, api: SessionHostBridgeApi, channel: string): Promise<number> {
  await connect(runtime)
  const portChannel = `${channel}:port`
  // 传输层:通道名是调用方给的(宿主口 / 端口),不是壳通道。
  const connectChannel = `${channel}:connect`
  return new Promise<number>((resolve, reject) => {
    runtime.awaitingPorts.set(portChannel, { resolve, reject })
    api.invoke(connectChannel).catch((error: unknown) => {
      runtime.awaitingPorts.delete(portChannel)
      reject(error instanceof Error ? error : new Error(String(error)))
    })
  })
}

function createSessionHostApi(runtime: SessionHostRuntime): SessionHostBridgeApi {
  const api: SessionHostBridgeApi = {
    invoke: async (channel, ...args) => {
      await connect(runtime)
      return new Promise<unknown>((resolve, reject) => {
        const id = runtime.nextId++
        runtime.pending.set(id, { resolve, reject })
        try {
          send(runtime, { t: 'invoke', id, channel, args })
        } catch (error) {
          runtime.pending.delete(id)
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
    },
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
          // 有人在听就要有线:懒连(连上时会把全部订阅报一遍)。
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
    requestWirePort: async (channel) => {
      await requestPort(runtime, api, channel)
    },
  }
  return api
}

async function openWireTransport(runtime: SessionHostRuntime, api: SessionHostBridgeApi, channel: string): Promise<WireTransport> {
  const portChannel = `${channel}:port`
  runtime.directChannels.add(portChannel)
  const portId = await requestPort(runtime, api, channel)
  const sink = runtime.wirePorts.get(portId)
  if (!sink) throw new Error(runtime.failureText('hostConnectionLost'))
  let closed = false
  return {
    post(message) {
      if (closed || !runtime.wirePorts.has(portId)) throw new Error(runtime.failureText('hostConnectionLost'))
      send(runtime, { t: 'pm', port: portId, msg: message })
    },
    onMessage(cb): Unsubscribe {
      sink.onMessage.add(cb)
      return () => sink.onMessage.delete(cb)
    },
    onDisconnect(cb): Unsubscribe {
      sink.onDisconnect.add(cb)
      return () => sink.onDisconnect.delete(cb)
    },
    close() {
      if (closed) return
      closed = true
      if (runtime.wirePorts.delete(portId)) trySend(runtime, { t: 'pc', port: portId })
    },
  }
}

function closeSessionHost(runtime: SessionHostRuntime): void {
  runtime.disposed = true
  const unwatchPeer = runtime.unwatchPeer
  unwatchPeer?.()
  runtime.unwatchPeer = null
  const unwatchReachability = runtime.unwatchReachability
  unwatchReachability?.()
  runtime.unwatchReachability = null
  if (runtime.retryTimer) clearTimeout(runtime.retryTimer)
  runtime.generation += 1
  runtime.abandonOpening?.()
  runtime.abandonOpening = null
  runtime.opening = null
  stopTimers(runtime)
  runtime.pipe?.close()
  runtime.pipe = null
  setState(runtime, 'closed')
  failAll(runtime, '[session-host] client closed')
}

export function createSessionHostClient(open: SessionHostPipeOpener, options: SessionHostClientOptions = {}): SessionHostClient {
  const runtime = createSessionHostRuntime(open, options)
  const api = createSessionHostApi(runtime)
  return {
    api,
    openWireTransport: (channel) => openWireTransport(runtime, api, channel),
    state: () => runtime.state,
    onStateChange: (cb) => {
      runtime.stateListeners.add(cb)
      return () => runtime.stateListeners.delete(cb)
    },
    hello: () => runtime.lastHello,
    connect: () => connect(runtime),
    reconnectNow: (request) => reconnectNow(runtime, request),
    close: () => closeSessionHost(runtime),
  }
}

/**
 * 客户端心跳拍子(设备连接用,线没有 ping):宿主一拍的一半。与宿主同拍时,两边相位漂到一起,一拍里就可能一个 hb 都没有
 * (醒着也会被关窗),冻住多短都可能已被关;半拍保证宿主每一拍里至少收到一次,也让 frozenMs 有 10 s。
 */
export const SESSION_HOST_CLIENT_HEARTBEAT_MS = HOST_WS_HEARTBEAT_MS / 2
