// Open device links with BatchMode. Explicit sign-in may ask once for credentials or host trust;
// Windows persists trust and the installed key, and other platforms can reuse the control connection.
import { serverProtocolTooOld } from '@gugu/core/cloud/serverMachineHealth'
import { ACCOUNT_APP_CALL, ACCOUNT_APP_REPLY } from './account-app-calls'
import { spawn } from '@gugu/core/local/childProcess'
import type { BrowserWindow } from 'electron'
import {
  SSH_LINK_CHANNELS,
  sshPathFailed,
  type SshLinkAnswer,
  type SshLinkFailure,
  type SshLinkOpenResult,
  type SshUpgradeEvent,
} from '../../shared/ssh-link'
import type { TunnelMachines } from './tunnel-machines'
import type { DirectTerminalAskpass, SshKeyInstallOutcome } from '../../src/session/shared/ssh-prompt'
import { createSshAutoUpgrader, sshServerUpgradeRunner, type SshAutoUpgrader } from './ssh-install/auto-upgrade'
import { buildEnsureMasterArgs, changedHostKey, classifySshFailure, hostForKnownHosts } from './ssh-install/logic'
import { systemSpawnSsh } from './ssh-install/system'
import type { DeviceCapabilities } from '@gugu/core/shared/types/chat'
import type { DeviceRpcRequester } from '@gugu/core/cloud/deviceRpcRequester'
import type { SharedSshLinks } from '../device-rpc-requester'
import type { HeldFileSshLinks } from '../projectFileSsh'
import { sshBatchArgs } from './ssh-batch'
import { remoteServerStartCommand } from './server-names'
import { updateVerifiedHostKey } from './ssh-host-key-recovery'
import { classifyLinkExit, createSshLinkManager, type SshLinkManager } from './ssh-link'
import type { TurnRelay } from './turn-relay'
import { WINDOW_ACCOUNT_NOT_SHOWN, WINDOW_CALL, WINDOW_REPLY, windowPieceJoiner, windowPieces } from '../foundation/server/attach-protocol'
import { findSshMachine, sshTargetOf, terminalControlPath, type SshMachine, type SshMachineStore } from './ssh-machines'
import { createTerminalAskpass } from './ssh-prompts'

const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/
const validDeviceId = (value: unknown): value is string => typeof value === 'string' && DEVICE_ID.test(value)

/** 与会话页「下次免密」提示同一条事件(src/session/shared/ssh-key-install.ts)。 */
const KEY_INSTALL_EVENT = 'ssh-key-install:done'

/**
 * 设备连接开不起来的原因交给渲染层之前:太旧的,这台桌面够得着就当场替它升级,报「正在更新」;
 * 冷却中 / 没有升级器 = 如实报太旧。纯函数(升级器注入)。
 */
export function openOutcome(
  deviceId: string,
  result: { ok: true } | { ok: false; reason: SshLinkFailure },
  upgrader: Pick<SshAutoUpgrader, 'request'> | null,
): SshLinkOpenResult {
  if (result.ok) return result
  if (result.reason === 'outdated' && upgrader?.request(deviceId)) return { ok: false, reason: 'updating' }
  return { ok: false, reason: result.reason }
}

/** 登录那一下的 ssh 结束了:成没成、没成为什么。纯函数。 */
export function classifySignInExit(code: number | null, stderr: string, host = ''): SshLinkOpenResult {
  if (code === 0) return { ok: true }
  const failure = classifySshFailure(stderr)
  if (failure === 'authFailed' || failure === 'hostKeyRejected') return { ok: false, reason: 'signInRequired' }
  if (failure === 'hostKeyChanged') {
    return { ok: false, reason: 'hostKeyChanged', hostKey: changedHostKey(stderr, host) }
  }
  return { ok: false, reason: 'unreachable' }
}

export function registerSshLinkIpc(options: {
  ipcMain: Electron.IpcMain
  getWindow: () => BrowserWindow | null
  store: SshMachineStore
  currentUserId: () => Promise<string | null>
  installKey?: (machine: SshMachine, controlPath: string | null, password: string) => Promise<SshKeyInstallOutcome>
  log?: (message: string, fields?: Record<string, unknown>) => void
  /** 太旧时替它升级装哪条通道(与桌面自己的更新通道一致);不给 = 不替它升级(只报太旧)。 */
  upgradeChannel?: 'stable' | 'beta'
  /** 单测替身;默认按 upgradeChannel 真升。 */
  upgrader?: SshAutoUpgrader
  /** Heartbeat facts and update requests use the same owner-bound device path as the device page. */
  readCapabilities?: (deviceId: string) => Promise<DeviceCapabilities | null>
  callUpdate?: DeviceRpcRequester['call']
  /**
   * 远程隧道:这台电脑没有它的 SSH 映射、但经中转连通了的机器(tunnel-machines.ts)。设备连接照样开在它上面;
   * 不替它升级(它自己经咕咕云升级)、不问登录(只用咕咕钥匙)。
   */
  tunnels?: Pick<TunnelMachines, 'linkMachine' | 'reportBroken' | 'linkRefused' | 'linkOpened'>
  /**
   * The signed-in account, when `deviceId` is its process on this computer: the link goes to that process's attach
   * socket. Never upgraded or signed in to: it is this build, started by this window.
   */
  localAccount?: (deviceId: string) => { accountId: string; socket: string } | null
  /** What this window answers its own account process (window-calls.ts): only over a link to that process, whose account it names. */
  answerWindowCall?: (method: string, params: unknown, account: string) => Promise<unknown>
  /** The link to an account's process of this computer is gone. */
  accountLinkLost?: (account: string) => void
  relay?: () => Promise<TurnRelay | null>
}): SshLinkManager & SharedSshLinks & HeldFileSshLinks {
  const send = (channel: string, payload: unknown) => {
    const win = options.getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }
  const machineFor = async (deviceId: string): Promise<SshMachine | null> => {
    const userId = await options.currentUserId()
    return userId ? findSshMachine(options.store.list(), deviceId, userId) : null
  }
  // A tunnel's link that failed: the SSH path itself (rebuild the route now), or the machine's server said no (the route
  // works; the tunnel steps aside for Gugu Cloud and tries again on its backoff).
  const reportTunnelLink = (deviceId: string, reason: SshLinkFailure, detail?: string) => {
    if (sshPathFailed(reason)) options.tunnels?.reportBroken(deviceId)
    else options.tunnels?.linkRefused(deviceId, detail ? `${reason}: ${detail}` : reason)
  }
  // 同一条连接,窗口之外主进程也在用(agent 的 session_* 跨机器,main.ts):它们按机器挂在这里,❌ 各开一条。
  const taps = new Map<string, Set<Parameters<SharedSshLinks['tap']>[1]>>()
  // Whose process each link of this computer's own goes to, from its opening on, left or not: what that process asks is
  // answered here, and what it holds here goes back once the link is gone.
  const callers = new Map<string, { account: string; join: ReturnType<typeof windowPieceJoiner> }>()
  const lostCaller = (deviceId: string) => {
    const caller = callers.get(deviceId)
    if (caller && callers.delete(deviceId)) options.accountLinkLost?.(caller.account)
  }
  const links = createSshLinkManager({
    machineFor: async (deviceId) => {
      const local = options.localAccount?.(deviceId)
      if (local) {
        callers.set(deviceId, { account: local.accountId, join: windowPieceJoiner() })
        return { via: 'local', socket: local.socket }
      }
      const machine = await machineFor(deviceId)
      if (machine) return { target: sshTargetOf(machine), accountUserId: machine.ownerUserId, deviceLinkPaused: machine.deviceLinkPaused }
      const tunnel = options.tunnels?.linkMachine(deviceId)
      return tunnel ? { ...tunnel, via: 'tunnel' } : null
    },
    controlPath: terminalControlPath,
    ...(options.relay ? { relay: options.relay } : {}),
    onMessage: (deviceId, message) => {
      const asked = (message as { payload?: { type?: unknown; request_id?: unknown; method?: unknown; params?: unknown } } | null)?.payload
      // An account's process of this computer is answered here, one being left too: never handed to the page.
      const caller = asked?.type === WINDOW_CALL ? callers.get(deviceId) : null
      if (asked && caller) {
        const call = caller.join(asked)
        return call ? answerWindow(deviceId, caller.account, call) : undefined
      }
      if (asked?.type !== ACCOUNT_APP_REPLY) send(SSH_LINK_CHANNELS.message, { deviceId, message })
      for (const tap of [...(taps.get(deviceId) ?? [])]) tap.onMessage(message)
    },
    onData: (deviceId, piece) => {
      for (const tap of [...(taps.get(deviceId) ?? [])]) tap.onData?.(piece)
    },
    onClosed: (deviceId, failure) => {
      const viaTunnel = !!options.tunnels?.linkMachine(deviceId)
      send(SSH_LINK_CHANNELS.closed, { deviceId, reason: failure.reason, ...(viaTunnel ? { via: 'tunnel' } : {}) })
      for (const tap of [...(taps.get(deviceId) ?? [])]) tap.onClosed(failure.reason)
      lostCaller(deviceId)
      // 经中转的那条 SSH 断了(中转、网络):让远程隧道重新连一遍(❌ 留着一个看起来通着的映射)。
      // 那台机器的 server 自己答「不行」(没装、没在跑、没登这个账号…)时路是通的:重建只会再撞一次同一个答案,按退避再试。
      if (viaTunnel) reportTunnelLink(deviceId, failure.reason, failure.detail)
    },
    log: options.log,
  })
  // The account process asks the window (design §16.3); the answer goes back on the same link.
  // An account the window has left is refused at once (shuxue: «该账号不在前台»), while its process stops.
  const answerWindow = (deviceId: string, account: string, call: { request_id?: unknown; method?: unknown; params?: unknown }) => {
    const reply = (body: { result: unknown } | { error: { code: string; message: string } }) => {
      for (const payload of windowPieces({ type: WINDOW_REPLY, request_id: call.request_id, ...body })) {
        links.send(deviceId, { type: 'broadcast', event: 'broadcast', payload })
      }
    }
    if (!options.answerWindowCall) return void reply({ error: { code: 'unknown_method', message: 'This window answers no calls' } })
    const shown = () => !!options.localAccount?.(deviceId)
    const notShown = { error: { code: WINDOW_ACCOUNT_NOT_SHOWN, message: 'This window does not show that account now' } }
    if (!shown()) return void reply(notShown)
    const answer = options.answerWindowCall
    Promise.resolve().then(() => answer(String(call.method), call.params, account)).then(
      // Switched away while it was being answered: what the window found out is not that account's any more.
      (result) => reply(shown() ? { result } : notShown),
      (error: unknown) => reply({ error: {
        code: typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'window_failed',
        message: error instanceof Error ? error.message : String(error),
      } }),
    )
  }
  // 主动收掉不报 onClosed(ssh-link.ts):窗口那头关、机器被移除时,挂着的那几位(主进程)由这里告诉,否则它们一直以为线还在。
  const rawClose = links.close
  const close = (deviceId: string) => {
    holds.delete(deviceId); deferred.delete(deviceId)
    rawClose(deviceId)
    for (const tap of [...(taps.get(deviceId) ?? [])]) tap.onClosed('closed')
    lostCaller(deviceId)
  }
  // A file read in main holds the link (`hold`): the window letting go of its own use (its pipe reset, nobody listening)
  // waits for the read, which would otherwise die mid-file. Removing the machine or quitting still closes at once (`close`).
  const holds = new Map<string, number>(), deferred = new Set<string>()
  const hold = (deviceId: string) => {
    holds.set(deviceId, (holds.get(deviceId) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const left = (holds.get(deviceId) ?? 1) - 1
      if (left > 0) return void holds.set(deviceId, left)
      holds.delete(deviceId)
      if (deferred.delete(deviceId)) close(deviceId)
    }
  }
  const windowClose = (deviceId: string) => {
    if (holds.has(deviceId)) return void deferred.add(deviceId)
    close(deviceId)
  }
  const tap: SharedSshLinks['tap'] = (deviceId, handlers) => {
    const set = taps.get(deviceId) ?? new Set()
    set.add(handlers)
    taps.set(deviceId, set)
    return () => {
      set.delete(handlers)
      if (set.size === 0 && taps.get(deviceId) === set) taps.delete(deviceId)
    }
  }
  const channel = options.upgradeChannel
  const upgrader: SshAutoUpgrader | null =
    options.upgrader ??
    (channel
      ? createSshAutoUpgrader({
          run: sshServerUpgradeRunner({
            targetFor: async (deviceId) => {
              const machine = await machineFor(deviceId)
              return machine ? sshTargetOf(machine) : null
            },
            currentUserId: options.currentUserId,
            readCapabilities: deviceId => {
              if (!options.readCapabilities) throw new Error('Server update capabilities are unavailable')
              return options.readCapabilities(deviceId)
            },
            call: (...args) => {
              if (!options.callUpdate) throw new Error('The shared device requester is unavailable')
              return options.callUpdate(...args)
            },
            controlPath: terminalControlPath,
            channel,
            spawnSsh: systemSpawnSsh(process.env),
          }),
          emit: (event: SshUpgradeEvent) => send(SSH_LINK_CHANNELS.upgradeState, event),
          log: options.log,
        })
      : null)

  async function verifyVersion(deviceId: string): Promise<SshLinkOpenResult> {
    const machine = await machineFor(deviceId)
    if (!machine) return { ok: false, reason: 'unmapped' }
    if (machine.deviceLinkPaused) return { ok: false, reason: 'disconnected' }
    if (upgrader?.upgrading(deviceId)) return { ok: false, reason: 'updating' }
    // Only an obsolete control-only link needs a fresh handshake. Preserve active readers and healthy links.
    if (serverProtocolTooOld(links.protocol(deviceId))) {
      if (holds.has(deviceId)) return { ok: false, reason: 'outdated' }
      close(deviceId)
    }
    const verified = await links.open(deviceId)
    if (verified.ok && serverProtocolTooOld(links.protocol(deviceId), { unknownIsTooOld: true })) return { ok: false, reason: 'outdated' }
    return verified
  }

  options.ipcMain.handle(SSH_LINK_CHANNELS.open, async (_event, deviceId: unknown, mode?: unknown): Promise<SshLinkOpenResult> => {
    if (!validDeviceId(deviceId)) return { ok: false, reason: 'unmapped' }
    if (mode === 'verify-version') return verifyVersion(deviceId)
    // The window uses the link again: a close it asked for while a read held it no longer stands.
    deferred.delete(deviceId)
    // 正在替它升级:这时开出去只会撞上还没换下来的旧版本,❌ 再起一个 ssh。
    const updating = upgrader?.upgrading(deviceId) === true
    if (updating && !links.isOpen(deviceId)) return { ok: false, reason: 'updating' }
    // 原因的原文只进日志(ssh-link.ts 已记),渲染层只拿原因码。
    const result = await links.open(deviceId)
    // 经远程隧道的机器:不替它升级(它自己经咕咕云换版本);SSH 这一段连不上 = 中转那条路坏了,让远程隧道重连。
    if (!(await machineFor(deviceId)) && options.tunnels?.linkMachine(deviceId)) {
      if (result.ok) options.tunnels.linkOpened(deviceId)
      else reportTunnelLink(deviceId, result.reason, result.detail)
      return result.ok ? result : { ...result, via: 'tunnel' }
    }
    const outcome: SshLinkOpenResult = updating ? { ok: false, reason: 'updating' } : openOutcome(deviceId, result, upgrader)
    return !result.ok && result.controlOnly && !outcome.ok ? { ...outcome, controlOnly: true } : outcome
  })
  options.ipcMain.handle(SSH_LINK_CHANNELS.upgrade, async (_event, request: { deviceId?: unknown; force?: unknown; desktopTooOld?: unknown; now?: unknown }) => {
    if (!request || !validDeviceId(request.deviceId) || !upgrader) return false
    if (!(await machineFor(request.deviceId))) return false
    return upgrader.request(request.deviceId, { force: request.force === true, desktopTooOld: request.desktopTooOld === true, now: request.now === true })
  })
  options.ipcMain.handle(SSH_LINK_CHANNELS.send, (_event, request: { deviceId?: unknown; message?: unknown }) => {
    if (!request || typeof request.deviceId !== 'string') return false
    const type = (request.message as { payload?: { type?: unknown } } | null)?.payload?.type
    if (type === ACCOUNT_APP_CALL || type === WINDOW_REPLY) return false
    return links.send(request.deviceId, request.message)
  })
  options.ipcMain.handle(SSH_LINK_CHANNELS.close, (_event, deviceId: unknown) => {
    if (typeof deviceId === 'string') windowClose(deviceId)
  })

  options.ipcMain.handle(SSH_LINK_CHANNELS.setPaused, async (_event, deviceId: unknown, paused: unknown) => {
    if (!validDeviceId(deviceId) || typeof paused !== 'boolean') return false
    const machine = await machineFor(deviceId)
    if (!machine) return false
    if ((machine.deviceLinkPaused === true) !== paused) {
      options.store.remember({ ...machine, deviceLinkPaused: paused ? true : undefined })
    }
    if (paused) windowClose(deviceId)
    return true
  })

  // Recovery is bound to a registered account/device pair; the renderer supplies no command or filename.
  const starts = new Map<string, Promise<SshLinkOpenResult>>()
  options.ipcMain.handle(SSH_LINK_CHANNELS.startService, async (_event, deviceId: unknown): Promise<SshLinkOpenResult> => {
    if (!validDeviceId(deviceId)) return { ok: false, reason: 'unmapped' }
    const machine = await machineFor(deviceId)
    if (!machine) return { ok: false, reason: 'unmapped' }
    if (machine.deviceLinkPaused) return { ok: false, reason: 'disconnected' }
    const id = machine.ownerUserId + ':' + deviceId
    const existing = starts.get(id)
    if (existing) return existing
    const start = async (): Promise<SshLinkOpenResult> => {
      const before = await links.open(deviceId)
      if (before.ok || before.reason !== 'notRunning') return before
      const current = await machineFor(deviceId)
      if (!current || JSON.stringify(current) !== JSON.stringify(machine)) return { ok: false, reason: 'unmapped' }
      const command = remoteServerStartCommand()
      const args = ['-o', 'StrictHostKeyChecking=yes', ...sshBatchArgs(sshTargetOf(machine), 'exec ' + command, terminalControlPath())]
      const result = await systemSpawnSsh(process.env)(args, { stdin: '', signal: AbortSignal.timeout(25_000) })
      if (result.code !== 0) {
        const failure = result.code === 255 ? classifyLinkExit(result).reason : 'notRunning'
        return { ok: false, reason: failure, detail: command }
      }
      const after = await links.open(deviceId)
      return after.ok ? after : { ...after, detail: command }
    }
    const operation = start().finally(() => starts.delete(id))
    starts.set(id, operation)
    return operation
  })

  type Conflict = NonNullable<Extract<SshLinkOpenResult, { ok: false }>['hostKey']>
  const conflicts = new Map<string, { machine: SshMachine; key: Conflict }>()
  options.ipcMain.handle(SSH_LINK_CHANNELS.verifyIdentity, async (_event, deviceId: unknown, fingerprint: unknown): Promise<boolean> => {
    if (!validDeviceId(deviceId) || typeof fingerprint !== 'string') return false
    const conflict = conflicts.get(deviceId)
    if (!conflict || conflict.key.fingerprint !== fingerprint) return false
    conflicts.delete(deviceId)
    const stillOwned = async () => JSON.stringify(await machineFor(deviceId)) === JSON.stringify(conflict.machine)
    if (!await stillOwned()) return false
    return updateVerifiedHostKey(sshTargetOf(conflict.machine), conflict.key, stillOwned).catch(() => false)
  })

  // ── 登录(人点的那一下)──────────────────────────────────────────────────────
  const signIns = new Map<string, { askpass: DirectTerminalAskpass | null; done: Promise<SshLinkOpenResult> }>()
  options.ipcMain.handle(SSH_LINK_CHANNELS.signIn, async (_event, deviceId: unknown): Promise<SshLinkOpenResult> => {
    if (!validDeviceId(deviceId)) return { ok: false, reason: 'unmapped' }
    const running = signIns.get(deviceId)
    if (running) return running.done
    const entry: { askpass: DirectTerminalAskpass | null; done: Promise<SshLinkOpenResult> } = {
      askpass: null,
      done: Promise.resolve({ ok: false, reason: 'unmapped' }),
    }
    entry.done = (async (): Promise<SshLinkOpenResult> => {
      const machine = await machineFor(deviceId)
      const controlPath = terminalControlPath()
      if (!machine) return { ok: false, reason: 'unmapped' }
      if (machine.deviceLinkPaused) return { ok: false, reason: 'disconnected' }
      conflicts.delete(deviceId)
      const install = options.installKey
      const askpass = await createTerminalAskpass(
        undefined,
        install ? (password) => install(machine, controlPath, password) : undefined,
      )
      entry.askpass = askpass
      let cancelled = false
      askpass.onSettled((_prompt, outcome) => { if (outcome === 'cancelled') cancelled = true })
      askpass.onPrompt((prompt) => send(SSH_LINK_CHANNELS.prompt, { deviceId, prompt }))
      askpass.onKeyInstall?.((outcome) => send(KEY_INSTALL_EVENT, { label: machine.display, outcome }))
      let installing: Promise<void> | void
      try {
        const exit = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
          const child = spawn('ssh', buildEnsureMasterArgs(sshTargetOf(machine), controlPath), {
            stdio: ['ignore', 'ignore', 'pipe'],
            env: { ...process.env, ...askpass.env },
          })
          let stderr = ''
          child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
            if (stderr.length < 16_384) stderr += chunk
          })
          child.on('error', (error) => resolve({ code: null, stderr: error.message }))
          child.on('close', (code) => resolve({ code, stderr }))
        })
        if (cancelled) return { ok: false, reason: 'signInRequired', cancelled: true }
        const outcome = classifySignInExit(exit.code, exit.stderr, hostForKnownHosts(sshTargetOf(machine)))
        if (!outcome.ok) {
          if (outcome.reason === 'hostKeyChanged' && outcome.hostKey?.fingerprint && outcome.hostKey.location) {
            conflicts.set(deviceId, { machine, key: outcome.hostKey })
          }
          options.log?.('ssh link: sign-in failed', { deviceId, code: exit.code, detail: exit.stderr.trim().split(/\r?\n/).slice(-3).join('\n') })
          return outcome
        }
        installing = askpass.authenticated?.()
      } finally {
        send(SSH_LINK_CHANNELS.prompt, { deviceId, prompt: null })
        // 装钥匙不用这个 askpass(复用共享连接,没有就自己带着刚答的密码再登一次):它的目录与套接字此刻就能收掉。
        void askpass.close()
      }
      // 勾了「以后不用再输密码」:钥匙装好再开设备连接 —— 没有共享连接(Windows)时,设备连接靠的就是这把钥匙。
      await installing
      return openOutcome(deviceId, await links.open(deviceId), upgrader)
    })()
    signIns.set(deviceId, entry)
    try {
      return await entry.done
    } finally {
      signIns.delete(deviceId)
    }
  })
  options.ipcMain.handle(SSH_LINK_CHANNELS.answer, (_event, answer: SshLinkAnswer) => {
    if (!answer || typeof answer.deviceId !== 'string' || typeof answer.promptId !== 'string') return false
    const askpass = signIns.get(answer.deviceId)?.askpass
    if (!askpass) return false
    return askpass.answer(answer.promptId, answer.value, answer.installKey ? { installKey: true } : undefined)
  })

  // 机器被移除 / 忘掉:它的设备连接当场收掉(❌ 留一条通到已经不归这台桌面管的机器的连接)。
  options.store.onChange(() => {
    const known = new Set(options.store.list().map((m) => m.deviceId))
    for (const deviceId of links.openDeviceIds()) if (!known.has(deviceId)) close(deviceId)
  })
  // closeAll 经 this.close 收,也走上面那一层。
  return Object.assign(links, { close, tap, hold, async owned(deviceId: string, accountId: string) {
    return (await options.currentUserId()) === accountId && !!findSshMachine(options.store.list(), deviceId, accountId)
  } })
}
