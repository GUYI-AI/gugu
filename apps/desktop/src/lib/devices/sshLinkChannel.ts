// #6264 渲染层这一侧的「设备连接」(远程 SSH 的机器,契约见 ./sshLink.ts)。
//
// 两件事:
//  · 这台桌面上有哪些远程 SSH 的机器(主进程记的本机映射,只算桌面此刻登着的账号装上的)—— 设备 RPC 客户端
//    据此给每台机器挑通道(在清单里 = 走 SSH,不在 = 走咕咕云);
//  · 一台机器的设备连接,形状与 Realtime 频道对齐(ready / send / 收到一条 / 断了),deviceRpc.ts 直接换用。
// 手机与网页里没有主进程 ⇒ 清单恒为空、没有设备连接:远程 SSH 的机器在那里经咕咕云用(owner 2026-10-08 选 B)。

import { sshMachineAddresses, sshMachineIdsOf, watchSshMachineAddresses } from '../sshMachineAddresses'
import { createSelectStore, patch, type Readable } from '../selectStore'
import { onAccountChange, replica } from '../replica'
import { REMOTE_PROTOCOL_VERSION, serverProtocolTooOld } from '@gugu/core/cloud/serverMachineHealth'
import { isDeviceOnline } from '@gugu/core/shared/enums/deviceModels'
import type { Device } from '@gugu/core/shared/types/chat'
import { readCachedDevices } from '../../store/devicesCache'
import { TUNNEL_MACHINES_CHANNELS, type TunnelState, type TunnelWant } from '../../../shared/tunnel-machines'
import {
  SSH_LINK_CHANNELS,
  SshLinkError,
  type SshLinkClosedEvent,
  type SshLinkFailure,
  type SshLinkMessageEvent,
  type SshLinkOpenResult,
  type SshLinkAnswer,
  type SshLinkPromptEvent,
  type SshUpgradeEvent,
} from '../../../shared/ssh-link'

type ElectronBridge = {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  eventOn(channel: string, cb: (data: unknown) => void): () => void
}

function bridge(): ElectronBridge | null {
  if (typeof window === 'undefined') return null
  return (window as unknown as { electronAPI?: ElectronBridge }).electronAPI ?? null
}

// ── 这台桌面上的远程 SSH 机器 ──────────────────────────────────────────────────

// 清单只有一份(sshMachineAddresses.ts);这里给设备 RPC 的同步判定读它此刻的值。
const NO_MACHINES: ReadonlySet<string> = new Set()

/** Waits for the list to be read (a read already on its way is joined); a failed read rejects and stays retryable. */
export async function sshMachinesReady(): Promise<void> {
  if (!bridge() || !sshMachineAddresses.key()) return
  watchSshMachineAddresses()
  await sshMachineAddresses.fetch()
}

/** Called after main acknowledges an auth mirror, including startup restore and token renewal: main filters by that owner. */
export async function refreshSshMachines(): Promise<void> {
  if (!bridge()) return
  watchSshMachineAddresses()
  await sshMachineAddresses.refresh()
  // Shown nowhere, the refresh only marked it stale: read now (a failed read rejects; the next ask reads again).
  if (!sshMachineAddresses.key()) return
  await sshMachineAddresses.fetch()
}

export function isSshMachine(deviceId: string): boolean {
  return currentSshMachineIds().has(deviceId)
}

/** The list as it is right now, for a one-moment routing decision outside rendering (surfaces read `useSshMachineIds`). */
function currentSshMachineIds(): ReadonlySet<string> {
  const reading = sshMachineAddresses.peek()
  return reading.state === 'value' ? sshMachineIdsOf(reading.value) : NO_MACHINES
}

export function subscribeSshMachineIds(listener: (ids: ReadonlySet<string>) => void): () => void {
  void sshMachinesReady().catch(() => undefined)
  let last = currentSshMachineIds()
  return sshMachineAddresses.subscribe([], () => {
    const next = currentSshMachineIds()
    if (next === last) return
    last = next
    listener(next)
  })
}


// ── 远程隧道:经中转连通了的机器(主进程 electron/server/tunnel-machines.ts) ─────────────────
//
// 「只经咕咕云连着」的机器(远程隧道、云电脑、别的电脑用远程 SSH 添加的)中转通着时,主进程经中转连过去;
// 连通了就与远程 SSH 的机器同一套 —— 设备连接、终端、浏览器、端口。连不上的原因单独记(❌ 混进远程 SSH 的「要先登录」)。

function tunnelStateOf(value: unknown): TunnelState | null {
  const state = value as TunnelState | null
  if (!state || !Array.isArray(state.ready) || typeof state.problems !== 'object' || !state.problems) return null
  return { ready: [...new Set(state.ready.filter((id): id is string => typeof id === 'string'))], problems: { ...state.problems } }
}

/** Which machines main has linked over a remote tunnel, and why the others are not. Pushed whole (`changed`, every `want` answer). */
export const tunnelLinks = replica({
  name: 'tunnelState',
  scope: 'device',
  read: async (): Promise<TunnelState> => {
    const electron = bridge()
    if (!electron) throw new Error('remote tunnels: no desktop main process here')
    wireTunnel(electron)
    const state = tunnelStateOf(await electron.invoke(TUNNEL_MACHINES_CHANNELS.state))
    if (!state) throw new Error('remote tunnels: unexpected state answer')
    return state
  },
  fresh: Infinity,
})

let tunnelWanted: ReadonlySet<string> = new Set()
/** Who acts on a change (device RPC re-picks its pipes, `waitForTunnel` wakes): notification only, the state is above. */
const tunnelListeners = new Set<(state: TunnelState) => void>()
let tunnelWired = false

/** The tunnel state now, for a one-moment decision outside rendering (routing a call, waiting for a link). */
function tunnelsNow(): TunnelState | null {
  const reading = tunnelLinks.peek()
  return reading.state === 'value' ? reading.value : null
}

function applyTunnelState(value: unknown): void {
  const next = tunnelStateOf(value)
  if (!next) return
  const shown = tunnelsNow()
  const same = shown !== null &&
    next.ready.length === shown.ready.length &&
    next.ready.every((id) => shown.ready.includes(id)) &&
    JSON.stringify(next.problems) === JSON.stringify(shown.problems)
  if (same) return
  tunnelLinks.set([], next)
  for (const listener of [...tunnelListeners]) listener(next)
}

function wireTunnel(electron: ElectronBridge): void {
  if (tunnelWired) return
  tunnelWired = true
  electron.eventOn(TUNNEL_MACHINES_CHANNELS.changed, applyTunnelState)
}

/** 这一端能不能自己经远程隧道连过去(有主进程 = 电脑上的咕咕;手机 / 网页没有)。 */
export function canOpenTunnels(): boolean {
  return bridge() !== null
}

/** 这台机器此刻经远程隧道连通着(设备连接走它)。Not read yet = not known linked: the call goes the cloud way. */
function isTunnelLinked(deviceId: string): boolean {
  const state = tunnelsNow()
  return state !== null && state.ready.includes(deviceId)
}

/** 设备连接(SSH 或远程隧道)走不走得通:设备 RPC 据此挑管道。 */
export function usesDeviceLink(deviceId: string): boolean {
  return isSshMachine(deviceId) || isTunnelLinked(deviceId)
}

/** Wait only for a requested tunnel's ready/failure event, before starting the task-host RPC budget. */
export async function waitForTunnel(deviceId: string): Promise<void> {
  await sshMachinesReady()
  // Not read yet: no problem known, so a wanted tunnel is still pending.
  const failed = () => { const known = tunnelsNow(); return known !== null && deviceId in known.problems }
  const pending = () => tunnelWanted.has(deviceId) && !usesDeviceLink(deviceId) && !failed()
  if (!pending()) return
  await new Promise<void>((resolve) => {
    const check = () => {
      if (pending()) return
      tunnelListeners.delete(check)
      resolve()
    }
    tunnelListeners.add(check)
    check()
  })
}

/** Act on tunnel changes (non-React code); a surface reads `tunnelLinks` instead. */
export function subscribeTunnelState(listener: (state: TunnelState) => void): () => void {
  const electron = bridge()
  if (electron) {
    wireTunnel(electron)
    // The first read lands in the replica, not through `applyTunnelState`: hear it once there.
    void tunnelLinks.prefetch().then(() => {
      const state = tunnelsNow()
      if (state && tunnelListeners.has(listener)) listener(state)
    })
  }
  tunnelListeners.add(listener)
  return () => {
    tunnelListeners.delete(listener)
  }
}

let lastWant = ''
/** 此刻要经远程隧道连的那些机器(在线、中转通着、这台电脑没有它的 SSH 映射)。没有主进程(手机 / 网页)= 不连。 */
export function wantTunnels(wants: readonly TunnelWant[]): void {
  const electron = bridge()
  if (!electron) return
  wireTunnel(electron)
  tunnelWanted = new Set(wants.map((want) => want.deviceId))
  const shown = tunnelsNow()
  if (shown) for (const listener of [...tunnelListeners]) listener(shown)
  const key = JSON.stringify([...wants].sort((a, b) => a.deviceId.localeCompare(b.deviceId)))
  if (key === lastWant) return
  lastWant = key
  void electron.invoke(TUNNEL_MACHINES_CHANNELS.want, wants).then(applyTunnelState, () => undefined)
}

// ── 一台机器的设备连接 ─────────────────────────────────────────────────────────

/** Absent until observed, null while connected, otherwise the last cause for this account and window. */
const linkProblems = createSelectStore<ReadonlyMap<string, SshLinkFailure | null>>(new Map(), { scope: 'account' })
/** For `useSelect`: each SSH machine's link problem right now. */
export const sshLinkProblems: Readable<ReadonlyMap<string, SshLinkFailure | null>> = linkProblems

/** 老到没法自动更新的那几台:deviceId → 请人在那台机器上跑的安装命令(随「没升成」一起来)。 */
const reinstallCommands = new Map<string, string>()

// A directory heartbeat describes the server, while a successful link open authenticates the SSH endpoint.
const verifyingVersions = new Map<string, { lastSeen: string; pending: boolean }>()
onAccountChange(() => {
  verifyingVersions.clear()
  reinstallCommands.clear()
})

function setLinkProblem(deviceId: string, next: SshLinkFailure | null | undefined): void {
  verifyingVersions.delete(deviceId)
  if (next !== 'updateFailed') reinstallCommands.delete(deviceId)
  patch(linkProblems, deviceId, next)
}

function hasPendingServerUpdate(caps: Device['capabilities'] | undefined): boolean {
  const update = caps?.server_update
  return !!update && update.state !== 'idle' && update.version !== caps?.app_version
}

/** A successful taskhost.open negotiated both ends of this device's application protocol. */
export function confirmSshServerVersion(deviceId: string): void {
  const problem = linkProblems.get().get(deviceId)
  if (problem !== 'outdated' && problem !== 'updateFailed') return
  if (hasPendingServerUpdate(readCachedDevices().find(row => row.device_id === deviceId)?.capabilities)) return
  setLinkProblem(deviceId, null)
}

export async function verifySshVersionOnHeartbeat(device: Device): Promise<void> {
  const id = device.device_id
  const problem = linkProblems.get().get(id)
  if (problem !== 'outdated' && problem !== 'updateFailed') return
  const caps = device.capabilities
  if (!isDeviceOnline(device.status) || serverProtocolTooOld(caps.remote_protocol, { unknownIsTooOld: true })
    || (caps.min_client_protocol ?? 0) > REMOTE_PROTOCOL_VERSION || hasPendingServerUpdate(caps)) {
    verifyingVersions.delete(id)
    return
  }
  const lastCheck = verifyingVersions.get(id)
  if (lastCheck?.pending || lastCheck?.lastSeen === device.last_seen_at) return
  const electron = bridge()
  if (!electron) return
  const check = { lastSeen: device.last_seen_at, pending: true }
  verifyingVersions.set(id, check)
  try {
    const result = await electron.invoke(SSH_LINK_CHANNELS.open, id, 'verify-version') as SshLinkOpenResult
    if (verifyingVersions.get(id) !== check) return
    if (result.ok) {
      setLinkProblem(id, null)
      for (const listener of [...signedInListeners]) listener(id)
    } else if (result.reason !== 'outdated' && result.reason !== 'updating') {
      recordLinkProblem(id, result.reason)
    }
  } finally {
    check.pending = false
  }
}

export type SshLinkHandle = {
  /** 接上了才 resolve;接不上 reject SshLinkError(带原因)。 */
  ready: Promise<void>
  send(message: unknown): Promise<void>
  close(): void
}

type LinkHandlers = { onMessage(message: unknown): void; onClosed(reason: SshLinkFailure): void }

const handlersByDevice = new Map<string, LinkHandlers>()

/** This window's device link, independently of remote tasks and the host's account. */
export function sshDisconnected(deviceId: string): boolean {
  return linkProblems.get().get(deviceId) === 'disconnected'
}

export async function disconnectSshDevice(deviceId: string): Promise<void> {
  const electron = bridge()
  if (!electron || !isSshMachine(deviceId) || sshDisconnected(deviceId)) return
  if (await electron.invoke(SSH_LINK_CHANNELS.setPaused, deviceId, true) !== true) throw new SshLinkError('unmapped', deviceId)
  const handlers = handlersByDevice.get(deviceId)
  handlersByDevice.delete(deviceId)
  setLinkProblem(deviceId, 'disconnected')
  handlers?.onClosed('disconnected')
}

export async function resumeSshDevice(deviceId: string): Promise<void> {
  const electron = bridge()
  if (!electron || await electron.invoke(SSH_LINK_CHANNELS.setPaused, deviceId, false) !== true) throw new SshLinkError('unmapped', deviceId)
  setLinkProblem(deviceId, undefined)
  for (const listener of [...signedInListeners]) listener(deviceId)
}
let eventsWired = false

// A repeated protocol mismatch is a link observation. The updater owns the outcome of the attempt.
function recordLinkProblem(deviceId: string, reason: SshLinkFailure): void {
  if (sshDisconnected(deviceId)) return
  if (reason === 'outdated' || reason === 'updating') {
    const latest = linkProblems.get().get(deviceId)
    if (latest === 'waitingIdle' || latest === 'confirmationRequired' || latest === 'updateFailed' || latest === 'updating') return
  }
  setLinkProblem(deviceId, reason)
}

function wireEvents(electron: ElectronBridge): void {
  if (eventsWired) return
  eventsWired = true
  electron.eventOn(SSH_LINK_CHANNELS.message, (data) => {
    const event = data as SshLinkMessageEvent | null
    if (event && typeof event.deviceId === 'string') handlersByDevice.get(event.deviceId)?.onMessage(event.message)
  })
  electron.eventOn(SSH_LINK_CHANNELS.upgradeState, (data) => applyUpgradeEvent(data as SshUpgradeEvent | null))
  electron.eventOn(SSH_LINK_CHANNELS.closed, (data) => {
    const event = data as SshLinkClosedEvent | null
    if (!event || typeof event.deviceId !== 'string') return
    // 远程隧道上的那条:原因由远程隧道自己报(subscribeTunnelState),❌ 冒成远程 SSH 的「要先登录」卡片。
    if (event.via !== 'tunnel') recordLinkProblem(event.deviceId, event.reason)
    handlersByDevice.get(event.deviceId)?.onClosed(event.reason)
  })
}

export function openSshLink(deviceId: string, handlers: LinkHandlers): SshLinkHandle {
  const electron = bridge()
  if (!electron || sshDisconnected(deviceId)) {
    const error = new SshLinkError(electron ? 'disconnected' : 'unmapped', deviceId)
    return {
      ready: Promise.reject(error),
      send: () => Promise.reject(error),
      close: () => undefined,
    }
  }
  wireEvents(electron)
  handlersByDevice.set(deviceId, handlers)
  let closed = false
  const current = () => !closed && handlersByDevice.get(deviceId) === handlers
  const ready = (electron.invoke(SSH_LINK_CHANNELS.open, deviceId) as Promise<SshLinkOpenResult>).then(
    (result) => {
      if (sshDisconnected(deviceId)) throw new SshLinkError('disconnected', deviceId)
      if (!result || !result.ok) {
        const reason = result && !result.ok ? result.reason : 'unreachable'
        if (current() && !(result && !result.ok && result.via === 'tunnel')) recordLinkProblem(deviceId, reason)
        if (result && !result.ok && result.controlOnly) return
        throw new SshLinkError(reason, deviceId)
      }
      if (current()) setLinkProblem(deviceId, null)
    },
    () => {
      if (current()) recordLinkProblem(deviceId, 'unreachable')
      throw new SshLinkError('unreachable', deviceId)
    },
  )
  return {
    ready,
    async send(message) {
      const sent = (await electron.invoke(SSH_LINK_CHANNELS.send, { deviceId, message })) as boolean
      if (!sent) throw new SshLinkError('unreachable', deviceId)
    },
    close() {
      if (closed) return
      closed = true
      if (handlersByDevice.get(deviceId) !== handlers) return
      handlersByDevice.delete(deviceId)
      if (linkProblems.get().get(deviceId) === null) setLinkProblem(deviceId, undefined)
      void electron.invoke(SSH_LINK_CHANNELS.close, deviceId).catch(() => undefined)
    },
  }
}

/**
 * 人点「登录」:经提问卡片问一次(密码 / 口令 / 新主机指纹),登上后主进程接着把设备连接开好。
 * 成了之后这台的「连不上」清掉,还在听推送的订阅者随之重新接上(deviceRpc.ts 的重开)。
 */
const signIns = new Map<string, Promise<SshLinkOpenResult>>()

export function signInSshMachine(deviceId: string): Promise<SshLinkOpenResult> {
  if (sshDisconnected(deviceId)) return Promise.resolve({ ok: false, reason: 'disconnected' })
  const active = signIns.get(deviceId)
  if (active) return active
  const attempt = performRecovery(deviceId, SSH_LINK_CHANNELS.signIn).finally(() => signIns.delete(deviceId))
  signIns.set(deviceId, attempt)
  return attempt
}

export async function startSshService(deviceId: string): Promise<SshLinkOpenResult> {
  return performRecovery(deviceId, SSH_LINK_CHANNELS.startService)
}

export async function trustVerifiedIdentity(deviceId: string, fingerprint: string): Promise<boolean> {
  return (await bridge()?.invoke(SSH_LINK_CHANNELS.verifyIdentity, deviceId, fingerprint)) === true
}

async function performRecovery(deviceId: string, channel: string): Promise<SshLinkOpenResult> {
  const electron = bridge()
  if (!electron) return { ok: false, reason: 'unmapped' }
  let result: SshLinkOpenResult
  try {
    result = (await electron.invoke(channel, deviceId)) as SshLinkOpenResult
  } catch {
    result = { ok: false, reason: 'unreachable' }
  }
  if (sshDisconnected(deviceId)) return { ok: false, reason: 'disconnected' }
  if (result.ok) {
    setLinkProblem(deviceId, null)
    for (const listener of [...signedInListeners]) listener(deviceId)
  } else if (!result.cancelled) {
    recordLinkProblem(deviceId, result.reason)
  }
  return result
}

const signedInListeners = new Set<(deviceId: string) => void>()

// ── 太旧时替它升级(主进程在做,这里只记进度、升完叫重连)─────────────────────────────

/** 正在替它升级的那几台:deviceId → 进度百分比(不知道总量 = null)。 */
const upgrades = createSelectStore<ReadonlyMap<string, number | null>>(new Map())


export function sshReinstallCommand(deviceId: string): string | null {
  return reinstallCommands.get(deviceId) ?? null
}
const upgradeEventListeners = new Set<(event: SshUpgradeEvent) => void>()

/** Presentation of one update event; this does not start an observer or send requests. */
export function subscribeSshUpgradeEvents(listener: (event: SshUpgradeEvent) => void): () => void {
  upgradeEventListeners.add(listener)
  return () => { upgradeEventListeners.delete(listener) }
}


/** 主进程报来的一步:在升 → 「正在更新」;升好 → 清掉问题并当场重连(与刚登上同一条路);只有升级失败事件才记为 updateFailed。 */
export function applyUpgradeEvent(event: SshUpgradeEvent | null): void {
  if (!event || typeof event.deviceId !== 'string') return
  const { deviceId } = event
  for (const listener of [...upgradeEventListeners]) listener(event)
  const current = linkProblems.get().get(deviceId)
  // Upgrade events describe software on the host. They cannot clear a later SSH or service failure.
  if (current && !['updating', 'outdated', 'updateFailed', 'waitingIdle', 'confirmationRequired'].includes(current)) {
    patch(upgrades, deviceId, undefined)
    if (event.phase === 'done' && current !== 'disconnected') for (const listener of [...signedInListeners]) listener(deviceId)
    return
  }
  if (event.phase === 'failed' && event.reinstall) reinstallCommands.set(deviceId, event.reinstall)
  else reinstallCommands.delete(deviceId)
  applyUpgradePhase(event, deviceId)
}

function applyUpgradePhase(event: SshUpgradeEvent, deviceId: string): void {
  if (event.phase === 'updating') {
    patch(upgrades, deviceId, typeof event.percent === 'number' ? event.percent : null)
    setLinkProblem(deviceId, 'updating')
  } else if (event.phase === 'waitingIdle' || event.phase === 'confirmationRequired') {
    patch(upgrades, deviceId, undefined)
    setLinkProblem(deviceId, event.phase)
  } else if (event.phase === 'desktopTooOld' || event.phase === 'unconfirmed') {
    // 连接本身没毛病;「请更新这台电脑上的咕咕」由那台机器报的协议窗口说(serverMachineNotices)。
    patch(upgrades, deviceId, undefined)
    setLinkProblem(deviceId, undefined)
  } else {
    patch(upgrades, deviceId, undefined)
    setLinkProblem(deviceId, event.phase === 'done' ? undefined : 'updateFailed')
    if (event.phase === 'done') for (const listener of [...signedInListeners]) listener(deviceId)
  }
}

/** For `useSelect`: the machines being upgraded (deviceId → percent, null = total unknown); subscribing wires main's events. */
export const sshUpgrades: Readable<ReadonlyMap<string, number | null>> = {
  get: upgrades.get,
  subscribe: (listener) => {
    const electron = bridge()
    if (electron) wireEvents(electron)
    return upgrades.subscribe(listener)
  },
}

/**
 * 请主进程替这台升级(会话页宿主说「太旧」时 / 人点「重试」时;设备连接开出太旧时主进程自己会发起)。
 * 返回此刻是不是在升。`force` = 人点的,不看失败后的冷却。
 */
export async function requestSshServerUpgrade(deviceId: string, options?: {
  force?: boolean
  /** 由「这台电脑太旧」发起:只换成匹配的版本;没发起(冷却中)不改连接状况。 */
  desktopTooOld?: boolean
  /** 人点了「现在重启更新」:那个账号有 agent 在跑也当场换。 */
  now?: boolean
}): Promise<boolean> {
  const electron = bridge()
  if (!electron) return false
  wireEvents(electron)
  let started = false
  try {
    started = (await electron.invoke(SSH_LINK_CHANNELS.upgrade, { deviceId, force: options?.force === true, desktopTooOld: options?.desktopTooOld === true, now: options?.now === true })) === true
  } catch {
    started = false
  }
  // The main process emits upgradeState when work starts. A declined or coalesced request
  // has no new outcome and must not overwrite an event received before this reply.
  return started
}

/** 人刚登上了这台(deviceRpc.ts 据此当场重开这台的频道,❌ 等退避计时)。 */
export function onSshMachineSignedIn(listener: (deviceId: string) => void): () => void {
  signedInListeners.add(listener)
  return () => {
    signedInListeners.delete(listener)
  }
}

export function answerSshSignInPrompt(answer: SshLinkAnswer): void {
  void bridge()?.invoke(SSH_LINK_CHANNELS.answer, answer).catch(() => undefined)
}

export function subscribeSshSignInPrompts(listener: (event: SshLinkPromptEvent) => void): () => void {
  const electron = bridge()
  if (!electron) return () => undefined
  return electron.eventOn(SSH_LINK_CHANNELS.prompt, (data) => {
    const event = data as SshLinkPromptEvent | null
    if (event && typeof event.deviceId === 'string') listener(event)
  })
}

/**
 * 建 agent 之前的在线判定,在添加这台机器的电脑上:远程 SSH 的机器只看设备连接(与侧栏、顶上卡片同一个说法),
 * 已知要先登录 / 那台机器上没登 → 当场抛。返回 true = 它是这台电脑用远程 SSH 添加的(调用方跳过心跳判定)。
 */
export async function ensureSshMachineUsable(deviceId: string): Promise<boolean> {
  await sshMachinesReady()
  if (!isSshMachine(deviceId)) return false
  const problem = linkProblems.get().get(deviceId) ?? null
  if (problem === 'disconnected' || problem === 'signInRequired' || problem === 'hostKeyChanged' || problem === 'notSignedIn') {
    throw new SshLinkError(problem, deviceId)
  }
  return true
}
