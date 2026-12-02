/**
 * #6264 设备连接(ssh-link.ts)接到渲染层:open / send / close,以及人点「登录」那一下(signIn)。
 * 契约见 src/lib/sshLink.ts。
 *
 * signIn:后台开的设备连接一律不弹问(BatchMode);要密码 / 口令 / 新主机指纹的机器,由人点「登录」,
 * 这里用与直连终端同一套 askpass + 提问卡片问一次,登上后共享连接一直留着(ControlPersist),再开设备连接不再问;
 * Windows 自带的 OpenSSH 没有共享连接,这一下记住的是新指纹(known_hosts)与装上的咕咕钥匙,之后 BatchMode 直接连上。
 * 密码提问上照样给「以后连这台机器不用再输密码」(下次免密,见 ssh-key-install.ts)。
 */
import { serverProtocolTooOld } from '@gugu/core/cloud/serverMachineHealth'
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
import type { SshKeyInstallOutcome } from '../../src/session/shared/ssh-prompt'
import type { DirectTerminalAskpass } from '../../src/session/shared/ssh-prompt'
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
import { findSshMachine, sshTargetOf, terminalControlPath, type SshMachine, type SshMachineStore } from './ssh-machines'
import { createTerminalAskpass } from './ssh-prompts'

const ID = /^[A-Za-z0-9_-]{1,128}$/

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

type SshLinkIpcOptions = {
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
}

type HostKeyConflict = NonNullable<Extract<SshLinkOpenResult, { ok: false }>['hostKey']>
type SignIn = { askpass: DirectTerminalAskpass | null; done: Promise<SshLinkOpenResult> }
type LinkTap = Parameters<SharedSshLinks['tap']>[1]
type UpgradeRequest = { deviceId?: unknown; force?: unknown; desktopTooOld?: unknown; now?: unknown }

function validDeviceId(deviceId: unknown): deviceId is string {
  return typeof deviceId === 'string' && ID.test(deviceId)
}

function connectForSignIn(machine: SshMachine, controlPath: string | null, askpass: DirectTerminalAskpass) {
  return new Promise<{ code: number | null; stderr: string }>((resolve) => {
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
}

class SshLinkIpc {
  // 窗口和主进程共用按机器开的设备连接；文件读通过 hold 让窗口请求的关闭延后。
  private readonly taps = new Map<string, Set<LinkTap>>()
  private readonly holds = new Map<string, number>()
  private readonly deferred = new Set<string>()
  private readonly starts = new Map<string, Promise<SshLinkOpenResult>>()
  private readonly conflicts = new Map<string, { machine: SshMachine; key: HostKeyConflict }>()
  private readonly signIns = new Map<string, SignIn>()
  private readonly links: SshLinkManager
  private readonly rawClose: SshLinkManager['close']
  private readonly upgrader: SshAutoUpgrader | null

  constructor(private readonly options: SshLinkIpcOptions) {
    this.links = this.createManager()
    this.rawClose = this.links.close
    this.upgrader = this.createUpgrader()
  }

  register(): SshLinkManager & SharedSshLinks & HeldFileSshLinks {
    const { ipcMain, store } = this.options
    ipcMain.handle(SSH_LINK_CHANNELS.open, (_event, deviceId: unknown, mode?: unknown) => this.open(deviceId, mode))
    ipcMain.handle(SSH_LINK_CHANNELS.upgrade, (_event, request: UpgradeRequest) => this.upgrade(request))
    ipcMain.handle(SSH_LINK_CHANNELS.send, (_event, request: { deviceId?: unknown; message?: unknown }) => this.sendMessage(request))
    ipcMain.handle(SSH_LINK_CHANNELS.close, (_event, deviceId: unknown) => this.windowClose(deviceId))
    ipcMain.handle(SSH_LINK_CHANNELS.setPaused, (_event, deviceId: unknown, paused: unknown) => this.setPaused(deviceId, paused))
    ipcMain.handle(SSH_LINK_CHANNELS.startService, (_event, deviceId: unknown) => this.startService(deviceId))
    ipcMain.handle(SSH_LINK_CHANNELS.verifyIdentity, (_event, deviceId: unknown, fingerprint: unknown) => this.verifyIdentity(deviceId, fingerprint))
    ipcMain.handle(SSH_LINK_CHANNELS.signIn, (_event, deviceId: unknown) => this.signIn(deviceId))
    ipcMain.handle(SSH_LINK_CHANNELS.answer, (_event, answer: SshLinkAnswer) => this.answer(answer))
    store.onChange(() => this.closeRemovedMachines())
    // closeAll 经 this.close 收，也走这里的关闭通知。
    return Object.assign(this.links, {
      close: (deviceId: string) => this.close(deviceId),
      tap: (deviceId: string, handlers: LinkTap) => this.tap(deviceId, handlers),
      hold: (deviceId: string) => this.hold(deviceId),
      owned: (deviceId: string, accountId: string) => this.owned(deviceId, accountId),
    })
  }

  private send(channel: string, payload: unknown) {
    const win = this.options.getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }

  private async machineFor(deviceId: string): Promise<SshMachine | null> {
    const userId = (await this.options.currentUserId().catch(() => null)) ?? null
    return userId ? findSshMachine(this.options.store.list(), deviceId, userId) : null
  }

  private async owned(deviceId: string, accountId: string) {
    return (await this.options.currentUserId()) === accountId && !!findSshMachine(this.options.store.list(), deviceId, accountId)
  }

  private async linkMachine(deviceId: string) {
    const machine = await this.machineFor(deviceId)
    if (machine) return { target: sshTargetOf(machine), accountUserId: machine.ownerUserId, deviceLinkPaused: machine.deviceLinkPaused }
    const tunnel = this.options.tunnels?.linkMachine(deviceId)
    return tunnel ? { ...tunnel, via: 'tunnel' as const } : null
  }

  private createManager(): SshLinkManager {
    return createSshLinkManager({
      machineFor: (deviceId) => this.linkMachine(deviceId),
      controlPath: terminalControlPath,
      onMessage: (deviceId, message) => {
        this.send(SSH_LINK_CHANNELS.message, { deviceId, message })
        for (const tap of [...(this.taps.get(deviceId) ?? [])]) tap.onMessage(message)
      },
      onData: (deviceId, piece) => {
        for (const tap of [...(this.taps.get(deviceId) ?? [])]) tap.onData?.(piece)
      },
      onClosed: (deviceId, failure) => this.linkClosed(deviceId, failure),
      log: this.options.log,
    })
  }

  private linkClosed(deviceId: string, failure: { reason: SshLinkFailure; detail?: string }) {
    const viaTunnel = !!this.options.tunnels?.linkMachine(deviceId)
    this.send(SSH_LINK_CHANNELS.closed, { deviceId, reason: failure.reason, ...(viaTunnel ? { via: 'tunnel' } : {}) })
    for (const tap of [...(this.taps.get(deviceId) ?? [])]) tap.onClosed(failure.reason)
    if (viaTunnel) this.reportTunnelLink(deviceId, failure.reason, failure.detail)
  }

  // A broken SSH path needs a rebuilt route. A refusal from the server uses the tunnel's backoff.
  private reportTunnelLink(deviceId: string, reason: SshLinkFailure, detail?: string) {
    if (sshPathFailed(reason)) this.options.tunnels?.reportBroken(deviceId)
    else this.options.tunnels?.linkRefused(deviceId, detail ? `${reason}: ${detail}` : reason)
  }

  private close(deviceId: string) {
    this.holds.delete(deviceId)
    this.deferred.delete(deviceId)
    const rawClose = this.rawClose
    rawClose(deviceId)
    for (const tap of [...(this.taps.get(deviceId) ?? [])]) tap.onClosed('closed')
  }

  private closeRemovedMachines() {
    const known = new Set(this.options.store.list().map((machine) => machine.deviceId))
    for (const deviceId of this.links.openDeviceIds()) if (!known.has(deviceId)) this.close(deviceId)
  }

  private hold(deviceId: string) {
    this.holds.set(deviceId, (this.holds.get(deviceId) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const left = (this.holds.get(deviceId) ?? 1) - 1
      if (left > 0) return void this.holds.set(deviceId, left)
      this.holds.delete(deviceId)
      if (this.deferred.delete(deviceId)) this.close(deviceId)
    }
  }

  private windowClose(deviceId: unknown) {
    if (typeof deviceId !== 'string') return
    if (this.holds.has(deviceId)) return void this.deferred.add(deviceId)
    this.close(deviceId)
  }

  private tap(deviceId: string, handlers: LinkTap) {
    const set = this.taps.get(deviceId) ?? new Set()
    set.add(handlers)
    this.taps.set(deviceId, set)
    return () => {
      set.delete(handlers)
      if (set.size === 0 && this.taps.get(deviceId) === set) this.taps.delete(deviceId)
    }
  }

  private createUpgrader(): SshAutoUpgrader | null {
    const { options } = this
    const channel = options.upgradeChannel
    return options.upgrader ?? (channel
      ? createSshAutoUpgrader({
          run: sshServerUpgradeRunner({
            targetFor: async (deviceId) => {
              const machine = await this.machineFor(deviceId)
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
          emit: (event: SshUpgradeEvent) => this.send(SSH_LINK_CHANNELS.upgradeState, event),
          log: options.log,
        })
      : null)
  }

  private async verifyVersion(deviceId: string): Promise<SshLinkOpenResult> {
    const machine = await this.machineFor(deviceId)
    if (!machine) return { ok: false, reason: 'unmapped' }
    if (machine.deviceLinkPaused) return { ok: false, reason: 'disconnected' }
    if (this.upgrader?.upgrading(deviceId)) return { ok: false, reason: 'updating' }
    // Only an obsolete control-only link needs a fresh handshake. Preserve active readers and healthy links.
    if (serverProtocolTooOld(this.links.protocol(deviceId))) {
      if (this.holds.has(deviceId)) return { ok: false, reason: 'outdated' }
      this.close(deviceId)
    }
    const verified = await this.links.open(deviceId)
    if (verified.ok && serverProtocolTooOld(this.links.protocol(deviceId), { unknownIsTooOld: true })) return { ok: false, reason: 'outdated' }
    return verified
  }

  private async open(deviceId: unknown, mode: unknown): Promise<SshLinkOpenResult> {
    if (!validDeviceId(deviceId)) return { ok: false, reason: 'unmapped' }
    if (mode === 'verify-version') return this.verifyVersion(deviceId)
    // The window uses the link again, clearing any pending close.
    this.deferred.delete(deviceId)
    const updating = this.upgrader?.upgrading(deviceId) === true
    if (updating && !this.links.isOpen(deviceId)) return { ok: false, reason: 'updating' }
    const result = await this.links.open(deviceId)
    if (!(await this.machineFor(deviceId)) && this.options.tunnels?.linkMachine(deviceId)) {
      if (result.ok) this.options.tunnels.linkOpened(deviceId)
      else this.reportTunnelLink(deviceId, result.reason, result.detail)
      return result.ok ? result : { ...result, via: 'tunnel' }
    }
    const outcome: SshLinkOpenResult = updating ? { ok: false, reason: 'updating' } : openOutcome(deviceId, result, this.upgrader)
    return !result.ok && result.controlOnly && !outcome.ok ? { ...outcome, controlOnly: true } : outcome
  }

  private async upgrade(request: UpgradeRequest) {
    if (!request || !validDeviceId(request.deviceId) || !this.upgrader) return false
    if (!(await this.machineFor(request.deviceId))) return false
    return this.upgrader.request(request.deviceId, { force: request.force === true, desktopTooOld: request.desktopTooOld === true, now: request.now === true })
  }

  private sendMessage(request: { deviceId?: unknown; message?: unknown }) {
    if (!request || typeof request.deviceId !== 'string') return false
    return this.links.send(request.deviceId, request.message)
  }

  private async setPaused(deviceId: unknown, paused: unknown) {
    if (!validDeviceId(deviceId) || typeof paused !== 'boolean') return false
    const machine = await this.machineFor(deviceId)
    if (!machine) return false
    if ((machine.deviceLinkPaused === true) !== paused) {
      this.options.store.remember({ ...machine, deviceLinkPaused: paused ? true : undefined })
    }
    if (paused) this.windowClose(deviceId)
    return true
  }

  // Recovery is bound to a registered account/device pair; the renderer supplies no command or filename.
  private async startService(deviceId: unknown): Promise<SshLinkOpenResult> {
    if (!validDeviceId(deviceId)) return { ok: false, reason: 'unmapped' }
    const machine = await this.machineFor(deviceId)
    if (!machine) return { ok: false, reason: 'unmapped' }
    if (machine.deviceLinkPaused) return { ok: false, reason: 'disconnected' }
    const id = machine.ownerUserId + ':' + deviceId
    const existing = this.starts.get(id)
    if (existing) return existing
    const operation = this.startRegisteredService(deviceId, machine).finally(() => this.starts.delete(id))
    this.starts.set(id, operation)
    return operation
  }

  private async startRegisteredService(deviceId: string, machine: SshMachine): Promise<SshLinkOpenResult> {
    const before = await this.links.open(deviceId)
    if (before.ok || before.reason !== 'notRunning') return before
    const current = await this.machineFor(deviceId)
    if (!current || JSON.stringify(current) !== JSON.stringify(machine)) return { ok: false, reason: 'unmapped' }
    const command = remoteServerStartCommand()
    const args = ['-o', 'StrictHostKeyChecking=yes', ...sshBatchArgs(sshTargetOf(machine), 'exec ' + command, terminalControlPath())]
    const result = await systemSpawnSsh(process.env)(args, { stdin: '', signal: AbortSignal.timeout(25_000) })
    if (result.code !== 0) {
      const failure = result.code === 255 ? classifyLinkExit(result).reason : 'notRunning'
      return { ok: false, reason: failure, detail: command }
    }
    const after = await this.links.open(deviceId)
    return after.ok ? after : { ...after, detail: command }
  }

  private async verifyIdentity(deviceId: unknown, fingerprint: unknown): Promise<boolean> {
    if (!validDeviceId(deviceId) || typeof fingerprint !== 'string') return false
    const conflict = this.conflicts.get(deviceId)
    if (!conflict || conflict.key.fingerprint !== fingerprint) return false
    this.conflicts.delete(deviceId)
    const stillOwned = async () => JSON.stringify(await this.machineFor(deviceId)) === JSON.stringify(conflict.machine)
    if (!await stillOwned()) return false
    return updateVerifiedHostKey(sshTargetOf(conflict.machine), conflict.key, stillOwned).catch(() => false)
  }

  private async signIn(deviceId: unknown): Promise<SshLinkOpenResult> {
    if (!validDeviceId(deviceId)) return { ok: false, reason: 'unmapped' }
    const running = this.signIns.get(deviceId)
    if (running) return running.done
    const entry: SignIn = { askpass: null, done: Promise.resolve({ ok: false, reason: 'unmapped' }) }
    entry.done = this.runSignIn(deviceId, entry)
    this.signIns.set(deviceId, entry)
    try {
      return await entry.done
    } finally {
      this.signIns.delete(deviceId)
    }
  }

  private async runSignIn(deviceId: string, entry: SignIn): Promise<SshLinkOpenResult> {
    const machine = await this.machineFor(deviceId)
    const controlPath = terminalControlPath()
    if (!machine) return { ok: false, reason: 'unmapped' }
    if (machine.deviceLinkPaused) return { ok: false, reason: 'disconnected' }
    this.conflicts.delete(deviceId)
    const install = this.options.installKey
    const askpass = await createTerminalAskpass(
      undefined,
      install ? (password) => install(machine, controlPath, password) : undefined,
    )
    entry.askpass = askpass
    let cancelled = false
    askpass.onSettled((_prompt, outcome) => { if (outcome === 'cancelled') cancelled = true })
    askpass.onPrompt((prompt) => this.send(SSH_LINK_CHANNELS.prompt, { deviceId, prompt }))
    askpass.onKeyInstall?.((outcome) => this.send(KEY_INSTALL_EVENT, { label: machine.display, outcome }))
    let installing: Promise<void> | void
    try {
      const exit = await connectForSignIn(machine, controlPath, askpass)
      if (cancelled) return { ok: false, reason: 'signInRequired', cancelled: true }
      const outcome = classifySignInExit(exit.code, exit.stderr, hostForKnownHosts(sshTargetOf(machine)))
      if (!outcome.ok) {
        this.recordSignInFailure(deviceId, machine, outcome, exit)
        return outcome
      }
      installing = askpass.authenticated?.()
    } finally {
      this.send(SSH_LINK_CHANNELS.prompt, { deviceId, prompt: null })
      // 装钥匙复用共享连接或刚答的密码，提问的目录和套接字此刻可以收掉。
      void askpass.close()
    }
    // 没有共享连接的系统靠刚装的钥匙开启设备连接。
    await installing
    return openOutcome(deviceId, await this.links.open(deviceId), this.upgrader)
  }

  private recordSignInFailure(
    deviceId: string,
    machine: SshMachine,
    outcome: Extract<SshLinkOpenResult, { ok: false }>,
    exit: { code: number | null; stderr: string },
  ) {
    if (outcome.reason === 'hostKeyChanged' && outcome.hostKey?.fingerprint && outcome.hostKey.location) {
      this.conflicts.set(deviceId, { machine, key: outcome.hostKey })
    }
    this.options.log?.('ssh link: sign-in failed', { deviceId, code: exit.code, detail: exit.stderr.trim().split(/\r?\n/).slice(-3).join('\n') })
  }

  private answer(answer: SshLinkAnswer) {
    if (!answer || typeof answer.deviceId !== 'string' || typeof answer.promptId !== 'string') return false
    const askpass = this.signIns.get(answer.deviceId)?.askpass
    if (!askpass) return false
    return askpass.answer(answer.promptId, answer.value, answer.installKey ? { installKey: true } : undefined)
  }
}

export function registerSshLinkIpc(options: SshLinkIpcOptions): SshLinkManager & SharedSshLinks & HeldFileSshLinks {
  return new SshLinkIpc(options).register()
}
