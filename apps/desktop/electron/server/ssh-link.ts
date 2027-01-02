/**
 * One SSH process per remote machine relays the device RPC frames on its authenticated shared connection.
 * BatchMode leaves interactive authentication to sign-in. Failures remain on this transport.
 * An upgrade requires an explicit protocol mismatch or a server that lacks the link command.
 * SSH keepalive detects closure. The renderer decides whether listeners still need a new connection.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import net from 'node:net'
import { spawn } from '@gugu/core/local/childProcess'
import {
  ATTACH_PROTOCOL_VERSION,
  encodeFrame,
  encodeJsonFrame, frameFits,
  FRAME,
  FrameDecoder,
  LINK_EXIT,
  LINK_PROTOCOL_MARK,
  LINK_PROTOCOL_MISMATCH_MARK,
  LINK_READY_MARK,
  parseDataFrame,
  parseJson,
} from '../foundation/server/attach-protocol'
import { REMOTE_PROTOCOL_VERSION, SERVER_UPDATE_CONTROL_RPCS, serverProtocolTooOld } from '@gugu/core/cloud/serverMachineHealth'
import { createDeviceRpcReplyEnvelope, parseDeviceRpcRequest } from '@gugu/core/cloud/deviceRpcProtocol'
import type { SshLinkFailure } from '../../shared/ssh-link'
import { classifySshFailure, unknownCommandLine, type SshTarget } from './ssh-install/logic'
import { sshBatchArgs } from './ssh-batch'
import { remoteServerPaths } from './server-names'
import { desktopServerChannel } from '../foundation/server-channel'
import { linkRefusal, readLinkAck } from './link-cli'
import type { TurnRelay } from './turn-relay'
import { PROJECTION_REMOTE_RPC } from '../../src/session/shared/extensions/projection-remote-rpc'
import { unwrapPayload } from '@gugu/core/cloud/payload'

const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,128}$/

/** That machine's gugu-server is from before `link`: see unknownCommandLine. */
const UNKNOWN_COMMAND = unknownCommandLine('link')

/** 从起进程到那边说「接上了」最多等多久(握手 + 登录 shell 的 rc + 起 CLI)。 */
const LINK_OPEN_TIMEOUT_MS = 30_000

/** 标记之前的字节(用户 rc 打的横幅)最多留多少:再多就不是我们的协议了。 */
const MAX_PREAMBLE_BYTES = 256 * 1024

export function sshLinkArgs(
  target: SshTarget,
  options: { controlPath: string | null; accountUserId: string; adoptSsh?: boolean; relayPort?: number },
): string[] {
  if (!ACCOUNT_ID.test(options.accountUserId)) throw new Error('账号 id 形状不对')
  // --adopt-ssh:老机器第一次被装它的那台桌面经 SSH 接上时补记「远程 SSH」。经远程隧道的中转连过去的 ❌ 带它
  // (那会把一台远程隧道的机器记成远程 SSH,设备列表标错、机器上限数错)。
  const adopt = options.adoptSsh === false ? '' : ' --adopt-ssh'
  // The desktop's TURN relay, on the same loopback port there. A port already taken there leaves the link itself working.
  const forward = options.relayPort === undefined ? [] : ['-o', 'ExitOnForwardFailure=no', '-R', `127.0.0.1:${options.relayPort}:127.0.0.1:${options.relayPort}`]
  return sshBatchArgs({ ...target, options: [...forward, ...(target.options ?? [])] }, `exec ${remoteServerPaths(desktopServerChannel()).binTilde} link --account ${options.accountUserId}${adopt}`, options.controlPath)
}

/** 还没接上就结束了:为什么(退出码 + 标准错误最后几行)。纯函数。 */
export function classifyLinkExit(info: { code: number | null; stderr: string }): { reason: SshLinkFailure; detail: string } {
  const detail = info.stderr.trim().split(/\r?\n/).slice(-3).join('\n') || `ssh 退出码 ${String(info.code)}`
  if (info.code === 255) {
    const failure = classifySshFailure(info.stderr)
    // 要人回答(密码 / 口令 / 新主机指纹)才连得上:后台连接不问,交给「登录」那一下。
    if (failure === 'authFailed' || failure === 'hostKeyRejected') return { reason: 'signInRequired', detail }
    if (failure === 'hostKeyChanged') return { reason: 'hostKeyChanged', detail }
    return { reason: 'unreachable', detail }
  }
  // 版本信号只有两种:老版本不认 link 这条命令;账号进程说设备连接协议对不上(退出码 + 标记行,缺一不算)。
  if (info.code === LINK_EXIT.usage && info.stderr.includes(UNKNOWN_COMMAND)) return { reason: 'outdated', detail }
  if (info.code === LINK_EXIT.protocolMismatch && info.stderr.includes(LINK_PROTOCOL_MISMATCH_MARK)) return { reason: 'outdated', detail }
  // 账号进程拒绝了(原因任意):照实报,❌ 当成太旧去升级。
  if (info.code === LINK_EXIT.refused) return { reason: 'refused', detail }
  if (info.code === LINK_EXIT.serverNotRunning) return { reason: 'notRunning', detail }
  if (info.code === LINK_EXIT.notSignedIn) return { reason: 'notSignedIn', detail }
  if (info.code === 127) return { reason: 'notInstalled', detail }
  return { reason: 'unreachable', detail }
}

/**
 * 标准输出上「接上了」之前的那一段:找到标记行,返回它之后的字节(已经是帧)。没找到 = null。
 * 标记前面可能是 rc 打的任何东西(含半行);标记本身由 CLI 打在单独一行上。
 */
export function afterReadyMark(buffer: Buffer): Buffer | null {
  const mark = Buffer.from(`${LINK_READY_MARK}\n`)
  const at = buffer.indexOf(mark)
  return at < 0 ? null : buffer.subarray(at + mark.length)
}

/**
 * 「接上了」之前那一段里 server 报的桌面↔server 协议号(LINK_PROTOCOL_MARK 那一行);老版本不报 = null。纯函数。
 */
export function linkProtocolFromPreamble(preamble: Buffer): number | null {
  const text = preamble.toString('utf8')
  const at = text.lastIndexOf(`${LINK_PROTOCOL_MARK} `)
  if (at < 0) return null
  const line = text.slice(at + LINK_PROTOCOL_MARK.length + 1).split('\n', 1)[0].trim()
  return /^\d{1,6}$/.test(line) ? Number(line) : null
}

/** via = tunnel:经远程隧道的中转连过去的(tunnel-machines.ts),不是这台电脑用远程 SSH 添加的。 */
type SshLinkMachine = { target: SshTarget; accountUserId: string; via?: 'ssh' | 'tunnel'; deviceLinkPaused?: true }

/**
 * One of this computer's own account processes (design §16.2): the window connects to its attach socket directly, with
 * the same frames the `link` command relays over SSH.
 */
type LocalLinkMachine = { via: 'local'; socket: string }

type SpawnLinkSsh = (args: string[]) => ChildProcessWithoutNullStreams

const systemSpawn: SpawnLinkSsh = (args) => spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] })

type LinkReady = { ok: true } | { ok: false; reason: SshLinkFailure; detail: string; controlOnly?: true }

type LinkFailure = { reason: SshLinkFailure; detail: string }

/** What a link runs over: an `ssh … link` process, or a local account process's socket. */
type LinkPipe = {
  write(bytes: Buffer): void
  /** Ends it from this side. */
  close(): void
  onBytes(listener: (chunk: Buffer) => void): void
  /** It ended, and why. */
  onEnd(listener: (failure: LinkFailure) => void): void
}

/**
 * The bytes before the link carries frames: the `link` command's ready mark over SSH, the account process's link ack on a
 * local socket. Null: not enough yet; otherwise how it opened and the frames after.
 */
type LinkOpening = (buffer: Buffer) => { ready: LinkReady; protocol: number | null; rest: Buffer } | null

type Link = {
  pipe: LinkPipe
  ready: Promise<LinkReady>
  open: boolean
  protocol: number | null
  /** A computer added over SSH: the TURN relay this link forwards to it, null when the relay could not run. */
  relay?: TurnRelay | null
}

export type SshLinkManager = {
  /** 开(或复用)这台机器的设备连接;接上了才回 ok。 */
  open(deviceId: string): Promise<LinkReady>
  /** 往这台机器写一条信封;连接没开着 = false(调用方按「断了」处理)。 */
  send(deviceId: string, message: unknown): boolean
  close(deviceId: string): void
  closeAll(): void
  isOpen(deviceId: string): boolean
  /** 此刻开着(或正在开)的那些。 */
  openDeviceIds(): string[]
  /** The remote protocol the open link's server reported (LINK_PROTOCOL_MARK); not open or not said = null. */
  protocol(deviceId: string): number | null
}

type SshLinkManagerOptions = {
  /** 这台设备怎么连(桌面此刻登着的账号装上的那条映射);没有 = unmapped。 */
  machineFor(deviceId: string): Promise<SshLinkMachine | LocalLinkMachine | null>
  controlPath(): string | null
  /** This desktop's TURN relay, for computers added over SSH (turn-relay.ts). */
  relay?(): Promise<TurnRelay | null>
  onMessage(deviceId: string, message: unknown): void
  /** A stream's raw piece (`D` frame, `file.stream`): main's own readers take these; the window never sees them. */
  onData?(deviceId: string, piece: { stream: string; offset: number; bytes: Buffer }): void
  /** 接上之后断了(ssh 心跳没了、那边重启、被收掉)。主动 close 不报。 */
  onClosed(deviceId: string, failure: { reason: SshLinkFailure; detail: string }): void
  log?: (message: string, fields?: Record<string, unknown>) => void
  spawnSsh?: SpawnLinkSsh
  /** Test seam: how a local account process's socket is connected (default `net.connect`). */
  connectLocal?: (socketPath: string) => net.Socket
  openTimeoutMs?: number
}

export function createSshLinkManager(options: SshLinkManagerOptions): SshLinkManager {
  const links = new Map<string, Link>()
  /** 主动收掉的:断开时 ❌ 报「断了」。 */
  const closing = new WeakSet<Link>()
  const log = options.log ?? (() => undefined)
  function start(deviceId: string, pipe: LinkPipe, opening: LinkOpening): Link {
    const { promise: ready, resolve: settleReady } = Promise.withResolvers<LinkReady>()
    const link: Link = { pipe, ready, open: false, protocol: null }
    let readySettled = false
    const finishReady = (value: LinkReady) => {
      if (readySettled) return
      readySettled = true
      clearTimeout(timer)
      link.open = value.ok || value.controlOnly === true
      settleReady(value)
    }
    const timer = setTimeout(() => {
      finishReady({ ok: false, reason: 'unreachable', detail: 'timeout' })
      pipe.close()
    }, options.openTimeoutMs ?? LINK_OPEN_TIMEOUT_MS)

    pipe.onBytes(readLinkOutput(deviceId, link, options, log, finishReady, opening))
    pipe.onEnd((failure) => {
      const wasOpen = link.open
      link.open = false
      if (links.get(deviceId) === link) links.delete(deviceId)
      if (!readySettled) return finishReady({ ok: false, ...failure })
      if (wasOpen && !closing.has(link)) {
        log('device link: closed', { deviceId, detail: failure.detail })
        options.onClosed(deviceId, failure)
      }
    })
    return link
  }

  /** The link over `ssh … link`: an empty link frame first (@@@win32-ssh-wake), then the command's ready mark. */
  function sshPipe(args: string[]): LinkPipe {
    const child = (options.spawnSsh ?? systemSpawn)(args)
    // @@@win32-ssh-wake Windows System32 OpenSSH doesn't relay the ready mark on idle stdin, so the link times out.
    // Send an empty link frame first. Existing servers only process message frames, so they ignore it.
    child.stdin.write(encodeFrame(FRAME.link))
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      if (stderr.length < 16_384) stderr += chunk
    })
    child.stdin.on('error', () => undefined)
    return {
      write: (bytes) => { child.stdin.write(bytes) },
      close: () => { child.stdin.end(); child.kill('SIGTERM') },
      onBytes: (listener) => { child.stdout.on('data', listener) },
      onEnd: (listener) => {
        let ended = false
        const end = (failure: LinkFailure) => { if (!ended) { ended = true; listener(failure) } }
        child.on('error', (error) => end({ reason: 'unreachable', detail: error.message }))
        child.on('close', (code) => end(classifyLinkExit({ code, stderr })))
      },
    }
  }

  /** The link to a local account process: its attach socket, greeted with a link frame as the `link` command does, as the window. */
  function localPipe(socketPath: string): LinkPipe {
    const socket = (options.connectLocal ?? ((at: string) => net.connect(at)))(socketPath)
    // It is this window's own account process: the hello says so, and the account process asks it back (window-calls.ts).
    socket.write(encodeJsonFrame(FRAME.link, { v: ATTACH_PROTOCOL_VERSION, window: true }))
    return {
      write: (bytes) => { socket.write(bytes) },
      close: () => { socket.destroy() },
      onBytes: (listener) => { socket.on('data', listener) },
      onEnd: (listener) => {
        // It closed because that process ended. Never `disconnected`: that is the person's own pause of a link, which the
        // page keeps closed, and this one opens again once the process is back (account-process-host.ts @@@account-process-again).
        let failure: LinkFailure = { reason: 'notRunning', detail: 'the account process closed the link' }
        socket.on('error', (error: NodeJS.ErrnoException) => {
          failure = error.code === 'ENOENT' || error.code === 'ECONNREFUSED'
            ? { reason: 'notRunning', detail: `the account process is not listening (${error.code})` }
            : { reason: 'unreachable', detail: error.message }
        })
        socket.on('close', () => listener(failure))
      },
    }
  }

  async function settleOpen(deviceId: string, link: Link): Promise<LinkReady> {
    links.set(deviceId, link)
    const result = await link.ready
    if (!result.ok) {
      if (!link.open && links.get(deviceId) === link) links.delete(deviceId)
      log('device link: could not open', { deviceId, reason: result.reason, detail: result.detail })
    }
    return result
  }

  return {
    async open(deviceId) {
      const machine = await options.machineFor(deviceId)
      if (!machine) return { ok: false, reason: 'unmapped', detail: 'no ssh mapping for this device' }
      if (machine.via === 'local') {
        const raced = links.get(deviceId)
        if (raced) return raced.ready
        return settleOpen(deviceId, start(deviceId, localPipe(machine.socket), localOpening))
      }
      if (machine.deviceLinkPaused) return { ok: false, reason: 'disconnected', detail: 'device link paused on this computer' }
      // A remote-tunnel machine is not one added over SSH: its video uses the account's connection servers.
      const relay = machine.via === 'tunnel' || !options.relay ? undefined : await options.relay()
      // 等 machineFor 的时候别处可能已经开了一条。
      const raced = links.get(deviceId)
      if (raced) return raced.ready
      let args: string[]
      try {
        args = sshLinkArgs(machine.target, {
          controlPath: options.controlPath(),
          accountUserId: machine.accountUserId,
          adoptSsh: machine.via !== 'tunnel',
          ...(relay ? { relayPort: relay.port } : {}),
        })
      } catch (error) {
        return { ok: false, reason: 'unreachable', detail: (error as Error).message }
      }
      const link = start(deviceId, sshPipe(args), sshOpening)
      link.relay = relay
      return settleOpen(deviceId, link)
    },
    send(deviceId, message) {
      const link = links.get(deviceId)
      if (!link?.open) return false
      const request = parseDeviceRpcRequest(message)
      if (serverProtocolTooOld(link.protocol, { unknownIsTooOld: false })) {
        if (!request) return false
        if (!SERVER_UPDATE_CONTROL_RPCS.has(request.type)) {
          options.onMessage(deviceId, { type: 'broadcast', event: 'broadcast', payload: createDeviceRpcReplyEnvelope(request.type, request.request_id, {
            error: { code: 'server_outdated', message: '请更新该设备上的咕咕' },
          }) })
          return true
        }
      }
      const frame = encodeJsonFrame(FRAME.message, link.relay !== undefined && request?.type === PROJECTION_REMOTE_RPC.watch
        ? withRelay(message, link.relay)
        : message)
      if (!frameFits(frame)) return false
      link.pipe.write(frame)
      return true
    },
    close(deviceId) {
      const link = links.get(deviceId)
      if (!link) return
      links.delete(deviceId)
      closing.add(link)
      link.open = false
      link.pipe.close()
    },
    closeAll() {
      for (const deviceId of [...links.keys()]) this.close(deviceId)
    },
    isOpen: (deviceId) => links.get(deviceId)?.open === true,
    openDeviceIds: () => [...links.keys()],
    protocol: (deviceId) => { const link = links.get(deviceId); return link?.open ? link.protocol : null },
  }
}

/** A picture watch going over this link says how its video reaches this desktop's relay from there. */
function withRelay(message: unknown, relay: TurnRelay | null): unknown {
  const envelope = unwrapPayload(message)
  const asked = { ...envelope, payload: { ...(envelope.payload as object), relay: relay?.server ?? null } }
  return envelope === message ? asked : { ...(message as object), payload: asked }
}

/** Over SSH: the `link` command's ready mark, after whatever the login shell's rc printed, and the protocol it said. */
const sshOpening: LinkOpening = (buffer) => {
  const rest = afterReadyMark(buffer)
  if (!rest) {
    if (buffer.length > MAX_PREAMBLE_BYTES) return { ready: { ok: false, reason: 'unreachable', detail: 'no ready mark' }, protocol: null, rest: Buffer.alloc(0) }
    return null
  }
  // Keep the authenticated link available for the controls that repair a version mismatch.
  const protocol = linkProtocolFromPreamble(buffer.subarray(0, buffer.length - rest.length))
  return {
    protocol,
    rest,
    ready: serverProtocolTooOld(protocol, { unknownIsTooOld: false })
      ? { ok: false, reason: 'outdated', detail: `server protocol ${String(protocol)}`, controlOnly: true }
      : { ok: true },
  }
}

/**
 * On a local account process's socket: its link ack (the same build as this window, so the same protocol); a refusal
 * reads as the `link` command would report it.
 */
const localOpening: LinkOpening = (buffer) => {
  const ack = readLinkAck(buffer)
  if (!ack) return null
  if (ack.ok) return { ready: { ok: true }, protocol: REMOTE_PROTOCOL_VERSION, rest: ack.rest }
  const refusal = linkRefusal(ack.error)
  return { ready: { ok: false, ...classifyLinkExit({ code: refusal.code, stderr: refusal.stderr }) }, protocol: null, rest: Buffer.alloc(0) }
}

function readLinkOutput(
  deviceId: string,
  link: Link,
  options: Pick<SshLinkManagerOptions, 'onMessage' | 'onData'>,
  log: NonNullable<SshLinkManagerOptions['log']>,
  finishReady: (value: LinkReady) => void,
  opening: LinkOpening,
): (chunk: Buffer) => void {
  let before: Buffer | null = Buffer.alloc(0)
  const decoder = new FrameDecoder()
  const takeFrames = (chunk: Buffer) => {
    let frames
    try {
      frames = decoder.push(chunk)
    } catch (error) {
      log('device link: bad frame, closing', { deviceId, error: String(error) })
      link.pipe.close()
      return
    }
    for (const frame of frames) {
      if (frame.type === FRAME.data) {
        const piece = parseDataFrame(frame.payload)
        if (piece) options.onData?.(deviceId, piece)
        continue
      }
      if (frame.type !== FRAME.message) continue
      const message = parseJson<unknown>(frame.payload)
      if (message !== null) options.onMessage(deviceId, message)
    }
  }
  return (chunk: Buffer) => {
    if (before === null) return takeFrames(chunk)
    before = Buffer.concat([before, chunk])
    const opened = opening(before)
    if (!opened) return
    before = null
    link.protocol = opened.protocol
    finishReady(opened.ready)
    if (!opened.ready.ok && !opened.ready.controlOnly) return link.pipe.close()
    if (opened.rest.length) takeFrames(opened.rest)
  }
}
