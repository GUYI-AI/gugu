/**
 * #7199 手机当设备 —— 让云端的助理找得到、调得动这台手机:
 *  ① 登记:把自己写进设备行(gugu_devices,host_kind = phone),动作清单随行(capabilities.actions);
 *  ② 心跳:每 30 秒一次 —— 库那边 2 分钟没心跳就判离线,调用方据此当场说「手机上的咕咕没开」,❌ 假装发出去;
 *  ③ 收调用:订这台手机自己的设备 RPC 频道(gugu:{device_id}:rpc,私有,库按设备归属放行),请执行交给 core 的设备动作 host(与桌面同一份收发规矩)。
 *
 * 只在咕咕开着(含「后台守着」)时活着 —— 第一版不接推送(owner 2026-10-15)。被划掉之后心跳停,2 分钟后判离线。
 * 先登记再订频道:频道的放行看「这台设备在不在这个账号名下」,行还没有就会被拒。
 */
import { subscribeSetWithRemoval } from '@gugu/core/shared/subscribeSet';
import { redactAll } from '@gugu/session-shared/logger'
import { mobileWorkspaceText } from '@/i18n/registerMobileWorkspaceCatalog'
import { useSyncExternalStore } from 'react'
import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { deviceRpcChannelName } from '@gugu/core/cloud/deviceRpcProtocol'
import { identityDb } from '../../lib/supabase'
import { chatService } from '../../lib/chat'
import { listen, send } from '../../lib/connection'
import { joinDeviceTopic } from '../../lib/devices/deviceTopic'
import { rendererLogger } from '../../lib/log'
import { platform } from '../../platform'
import { closedPhoneOwnerQuiesceEntry, phoneClosureQuiesceEntry } from '../../platform/mobileRuntimeRegistry'
import {
  type DeviceActionsCapability,
} from '@gugu/core/shared/deviceActions'
import {
  type DeviceActionCallRecord,
  type DeviceActionProvider,
} from '@gugu/core/cloud/deviceActionHost'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { getRendererSession, observeRendererSession } from '../../lib/sessionPublication'
import { phoneHostSessionForHandoff, withPhoneHostAuthHandoff } from '../../lib/phoneHostAuth'
import { nativeAgent, phoneAgentAvailable, type PhoneAgentHostState } from '../local-agent/nativeAgent'
import {
  buildPhoneActionsCapability,
  capabilityFingerprint,
  phoneActionByName,
  type PhoneOsState,
} from './phoneActionCatalog'
import { createPhoneActionProvider, mergeCallRecord } from './phoneActionProvider'
import { nativePhoneActions, type NativeHealthStatus, type PhoneDeviceInfo } from './nativePhoneActions'
import { createPhoneDeviceRpcHost } from './phoneDeviceRpcHost'
import { readPhoneDataStatus } from './phoneDataActions'
import { phoneDeviceRow } from './phoneDeviceRow'
import { publishDeviceRow, type PublishedDeviceRows } from '@gugu/core/cloud/deviceRegistration'
import { resumePhoneAfterAccountClosure } from './phoneAccountClosureResume'
import { readPhoneInstallationOf } from './phoneInstallation'
import { replica } from '@/lib/replica'
import {
  effectiveGrants,
  groupGranted,
  phoneDeviceId,
  readPhoneDeviceSettings,
  pausePhoneDeviceForAccountClosure,
  setPhoneAgentHostEnabled,
  setPhoneDeviceEnabled,
  subscribePhoneDeviceSettings,
  thisPhoneDeviceId,
} from './phoneDeviceSettings'

const log = rendererLogger('mobile/phone-device')

/** 心跳间隔。库那边 2 分钟没心跳判离线(gugu_devices 的离线清扫),30 秒留足三次失手的余量。 */
export const PHONE_HEARTBEAT_MS = 30_000

type PhoneDeviceLink =
  | { state: 'off' }
  | { state: 'connecting' }
  | { state: 'online'; since: number }
  | { state: 'error'; message: string; at: number }

/** 「最近调用」的一条:host 记下的那份 + 动作的中文名。 */
interface PhoneActionCall extends DeviceActionCallRecord {
  title: string
}

const RECENT_CALLS_LIMIT = 30

interface PhoneDeviceSnapshot {
  link: PhoneDeviceLink
  deviceId: string | null
  /** 最近一次心跳成功的时刻。 */
  lastHeartbeatAt: number | null
  recent: readonly PhoneActionCall[]
  host: PhoneAgentHostState | null
}

const OFF: PhoneDeviceSnapshot = { link: { state: 'off' }, deviceId: null, lastHeartbeatAt: null, recent: [], host: null }
let snapshot: PhoneDeviceSnapshot = OFF
const listeners = new Set<() => void>()

function publish(next: Partial<PhoneDeviceSnapshot>): void {
  snapshot = { ...snapshot, ...next }
  for (const listener of [...listeners]) listener()
}

function subscribePhoneDevice(listener: () => void): () => void {
  return subscribeSetWithRemoval(listeners, listener)
}

export function usePhoneDevice(): PhoneDeviceSnapshot {
  return useSyncExternalStore(subscribePhoneDevice, () => snapshot, () => OFF)
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** 系统此刻给了什么。设置页「去授权」回来、App 回到前台、每次心跳前都重读。 */
export async function readPhoneOsState(): Promise<PhoneOsState> {
  const [runtime, special, health, data] = await Promise.all([nativePhoneActions.checkPermissions(), nativePhoneActions.specialStatus(), readHealthStatus(), readPhoneDataStatus()])
  return { runtime, special, health, data }
}

/** What the system grants this phone now (device): the one holder of the OS permission state. ❌ Persisted. */
export const phoneOsState = replica({
  name: 'phoneOsState',
  scope: 'device',
  read: () => readPhoneOsState(),
})

function osNow(): PhoneOsState | null {
  const reading = phoneOsState.peek()
  return reading.state === 'value' ? reading.value : null
}

/**
 * A new read of the OS state (heartbeat, foreground return, the settings page through refreshPhoneDevice): `reread`
 * reads anew and the read begun last lands, so a permission changed in the system settings is not answered by an older
 * read. Whether the caller goes on (the session that asked is still the current one) is the caller's.
 */
async function readLatestOs(isCurrent: () => boolean): Promise<boolean> {
  await phoneOsState.reread()
  return isCurrent()
}

/** 网页比安装包新时,原生还没有 healthStatus:如实标成「这个版本读不了」(old_app),❌ 让整份系统状态读失败。 */
async function readHealthStatus(): Promise<NativeHealthStatus> {
  try {
    return await nativePhoneActions.healthStatus()
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    if (code === 'UNIMPLEMENTED' || /not implemented|No method \w+ found/i.test(String((error as { message?: unknown } | null)?.message ?? ''))) {
      return { supported: false, granted_types: [], background_supported: false, background_granted: false, old_app: true }
    }
    throw error
  }
}

interface Session {
  ownerId: string
  delegateNativeStopToAccountClosure: () => void
  stop: () => void
  /** 停下之后:等还在路上的那一拍心跳落地(断开时先等它,再删设备行 —— ❌ 删完又被它写回来)。 */
  drain: () => Promise<void>
  /** 授权或系统权限变了:重读、重新登记(不等下一拍心跳)。 */
  refresh: () => Promise<void>
}

let session: Session | null = null
let previousSessionDrain: Promise<void> = Promise.resolve()
let activeProvider: { ownerId: string; provider: DeviceActionProvider } | null = null

/** Native host forwards existing device actions through this same permission-aware provider. */
export function getPhoneDeviceActionProvider(ownerId: string): DeviceActionProvider | null {
  return activeProvider?.ownerId === ownerId ? activeProvider.provider : null
}

/**
 * 开始当设备(总开关开着、登录着时由 PhoneDeviceRoot 调)。同一时刻只有一份;再调一次先停旧的。
 * `noticeLabel`:常驻通知上那句话 —— 正在被调用时说调的是什么,其余时候说「助理可以用这台手机」。
 */
export function startPhoneDevice(options: {
  userId: string
  hostEnabled?: boolean
  noticeLabel: (running: readonly PhoneActionCall[]) => string
  claimNotice: (label: string) => () => void
}): () => void {
  session?.stop()
  const beforeBoot = previousSessionDrain
  const { userId } = options
  let alive = true
  const isAlive = () => alive
  let deviceId: string | null = null
  let installId: string | null = null
  let info: PhoneDeviceInfo | null = null
  let capability: DeviceActionsCapability | null = null
  const published: PublishedDeviceRows = new Map()
  let stopListening: (() => void) | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let releaseNotice: (() => void) | null = null
  let noticeText: string | null = null
  let beating: Promise<void> | null = null
  let joined = false
  let collecting = false
  const embeddedHost = phoneAgentAvailable() && options.hostEnabled === true
  let appActive = !platform.subscribeAppActive
  let hostConfigured = false
  let hostReading: symbol | null = null
  let hostTimer: ReturnType<typeof setInterval> | null = null
  let stoppingHost: Promise<void> | null = null
  let closureOwnsNativeStop = false
  let booting: Promise<void> | null = null
  const readCurrentOs = () => readLatestOs(isAlive)
  let recent: PhoneActionCall[] = []

  const updateNotice = () => {
    // 停了之后(在途的调用这时才结束)❌ 再把常驻通知挂回来:stop 已经放手,再挂上就没人收了。
    if (!isAlive()) return
    const label = options.noticeLabel(recent.filter((call) => !call.finishedAt))
    if (label === noticeText) return
    const previous = releaseNotice
    noticeText = label
    releaseNotice = options.claimNotice(label)
    previous?.()
  }

  const provider = createPhoneActionProvider({
    action: phoneActionByName,
    granted: (group) => isAlive() && groupGranted(readPhoneDeviceSettings(userId), group),
    os: () => osNow(),
    manifest: () => capability?.actions ?? [],
    record: (entry) => {
      if (!isAlive()) return
      const title = phoneActionByName(entry.action)?.title ?? entry.action
      recent = mergeCallRecord(recent, { ...entry, title }, RECENT_CALLS_LIMIT)
      publish({ recent })
      updateNotice()
    },
  })
  activeProvider = { ownerId: userId, provider }

  const readHost = async (isCurrent: () => boolean) => {
    const host = await nativeAgent.hostState({ ownerId: userId })
    if (!isCurrent()) return
    publish({ host, ...(host.lastHeartbeatAt !== undefined ? { lastHeartbeatAt: host.lastHeartbeatAt } : {}), ...(host.ready ? { link: { state: 'online' as const, since: snapshot.link.state === 'online' ? snapshot.link.since : Date.now() } }
      : host.status === 'failed' ? { link: { state: 'error' as const, message: host.error ?? mobileWorkspaceText('phoneDevice.hostStartFailed'), at: Date.now() } } : {}) })
  }

  // The timer, foreground refresh and heartbeat share one UI read. Native
  // configuration must be able to continue even when a status read hangs.
  const refreshHost = () => {
    if (!hostConfigured || hostReading || !isAlive()) return
    const ticket = hostReading = Symbol()
    const isCurrent = () => isAlive() && hostReading === ticket
    void readHost(isCurrent).catch((error: unknown) => {
      if (!isCurrent()) return
      const reason = errorText(error)
      if (snapshot.host?.error !== reason) log.warn({ error: redactAll(reason) }, 'phone agent host status read failed')
      publish({ host: { ownerId: userId, deviceId: deviceId ?? undefined, status: 'failed', ready: false, sessions: [], error: reason },
        ...(snapshot.link.state === 'connecting' ? { link: { state: 'error' as const, message: reason, at: Date.now() } } : {}) })
    }).finally(() => { if (hostReading === ticket) hostReading = null })
  }
  const armHostPoll = () => {
    if (isAlive() && appActive && hostConfigured && hostTimer === null) hostTimer = setInterval(refreshHost, 2_000)
  }
  const parkHostPoll = () => {
    if (hostTimer !== null) clearInterval(hostTimer)
    hostTimer = null
  }

  let rpcHost: ReturnType<typeof createPhoneDeviceRpcHost> | null = null
  const rebuildCapability = () => {
    const os = osNow()
    if (!os) return false
    const next = buildPhoneActionsCapability(effectiveGrants(readPhoneDeviceSettings(userId)), os)
    if (capability && capabilityFingerprint(capability) === capabilityFingerprint(next)) return false
    capability = next
    return true
  }

  const heartbeat = async (readHostStatus: boolean): Promise<void> => {
    if (!isAlive() || !deviceId || !installId || !info) return
    try {
      if (!await readCurrentOs()) return
    } catch (error) {
      log.warn({ error: errorText(error) }, 'phone os state unreadable')
    }
    // 读系统那一下要等原生:这期间断开了(总开关关掉 / 退出登录)⇒ 这一拍不写,❌ 把刚删掉的设备行又写回来。
    if (!isAlive()) return
    rebuildCapability()
    if (!capability) return
    const nowIso = new Date().toISOString()
    const row = phoneDeviceRow({ deviceId, userId, installId, info, actions: capability, nowIso })
    if (embeddedHost) {
      // Node owns registration, heartbeat and RPC while the native host is enabled. Never race its
      // runtime truth with the old WebView's action-only device row.
      await withPhoneHostAuthHandoff(async () => {
        if (!isAlive() || !deviceId || !installId || !info) return
        const currentAuth = getRendererSession()
        if (!currentAuth || currentAuth.user.id !== userId) throw new Error(mobileWorkspaceText('phoneDevice.hostAuthChanged'))
        const auth = phoneHostSessionForHandoff(currentAuth)
        await nativeAgent.configure({ ownerId: userId, deviceId, installId, deviceInfo: info,
          supabaseUrl: getSupabaseUrl(), supabaseAnonKey: getSupabaseAnonKey(), accessToken: auth.access_token,
          refreshToken: auth.refresh_token, expiresAt: auth.expires_at,
          grants: effectiveGrants(readPhoneDeviceSettings(userId)), deviceRow: row })
      })
      const firstConfigure = !hostConfigured
      hostConfigured = true
      if (readHostStatus || firstConfigure) refreshHost()
      armHostPoll()
      return
    }
    await publishDeviceRow(identityDb, published, row, { nowIso, expectedDeviceId: deviceId }).catch((error: unknown) => {
      if (isAlive()) {
        const message = errorText(error)
        log.warn({ error: message }, 'phone device heartbeat failed')
        publish({ link: { state: 'error', message, at: Date.now() } })
      }
      throw error
    })
    if (!isAlive()) return
    publish({ lastHeartbeatAt: Date.now() })
    rpcHost?.beat()
    // 上一拍失败亮过「没连上」,这一拍写进去了、频道也在 ⇒ 回到已连接。
    if (joined && snapshot.link.state === 'error') publish({ link: { state: 'online', since: Date.now() } })
  }

  // 原生那边只在「通知与勿扰」连着时记新通知;断开 / 停下当场清空(behavior:手机上的数据只在被调用时读)。
  const syncCollecting = () => {
    const on = isAlive() && groupGranted(readPhoneDeviceSettings(userId), 'notifications')
    if (on === collecting) return
    collecting = on
    void nativePhoneActions.setNotificationCollecting({ on }).catch((error: unknown) => log.warn({ error: errorText(error) }, 'notification collecting not switched'))
  }

  const beat = (readHostStatus = true): Promise<void> => {
    // 一次只跑一拍:上一拍还在路上(弱网)时,这一拍并进去,❌ 两个 upsert 赛跑。
    return beating ??= heartbeat(readHostStatus).finally(() => { beating = null })
  }

  const subscribe = () => {
    if (!deviceId || embeddedHost) return
    const id = deviceId
    const topic = deviceRpcChannelName(id)
    stopListening = listen(topic, '*', (payload, event) => {
      void rpcHost?.onShared({ type: 'broadcast', event, payload }).catch((error: unknown) => log.warn({ error: errorText(error) }, 'phone device request failed'))
    }, (state, why) => {
      joined = state === 'stood'
      if (joined) {
        void send(topic, 'broadcast', { type: 'taskhost.ready' }).catch((error: unknown) => log.warn({ error: errorText(error) }, 'phone ready announce failed'))
        publish({ link: { state: 'online', since: snapshot.link.state === 'online' ? snapshot.link.since : Date.now() } })
        return
      }
      const message = why?.message ?? mobileWorkspaceText('phoneDevice.channelSubscribeFailed', { status: state })
      publish({ link: { state: 'error', message, at: Date.now() } })
    })
  }

  const boot = async () => {
    publish({ link: { state: 'connecting' } })
    try {
      // Changing between the native host and the legacy action-only endpoint must never
      // leave two responders on the same phone channel. Native stop resolves after exit.
      await beforeBoot
      if (!isAlive()) return
      if (!embeddedHost && phoneAgentAvailable()) {
        await ensurePhoneAgentHostStopped(userId)
        if (!isAlive()) return
        await nativeAgent.grants({ ownerId: userId, calendar: groupGranted(readPhoneDeviceSettings(userId), 'calendar') })
        if (!isAlive()) return
        collecting = false
        syncCollecting()
      }
      const installation = await readPhoneInstallationOf(userId)
      if (!isAlive()) return
      info = installation.info
      installId = installation.installId
      const id = deviceId = phoneDeviceId(installId, userId)
      if (!embeddedHost) rpcHost = createPhoneDeviceRpcHost({ userId, deviceId, provider, join: joinDeviceTopic,
        replyShared: async (payload) => { if (joined) await send(deviceRpcChannelName(id), 'broadcast', payload) },
        warn: (message) => log.warn({ message }, 'phone device RPC'),
      })
      await readCurrentOs()
      if (!isAlive()) return
      publish({ deviceId })
      rebuildCapability()
      await beat()
      if (!isAlive()) return
      subscribe()
      heartbeatTimer = setInterval(() => { void beat().catch(() => undefined) }, PHONE_HEARTBEAT_MS)
    } catch (error) {
      if (!isAlive()) return
      log.warn({ error: errorText(error) }, 'phone device start failed')
      publish({ link: { state: 'error', message: errorText(error), at: Date.now() } })
      // 第一拍没写进去(网络、令牌刚换):照样起心跳,下一拍成功后再订频道。
      if (!heartbeatTimer) {
        heartbeatTimer = setInterval(() => {
          void beat().then(() => { if (isAlive() && !stopListening) subscribe() }).catch(() => undefined)
        }, PHONE_HEARTBEAT_MS)
      }
    }
  }

  const unsubscribeSettings = subscribePhoneDeviceSettings(() => {
    syncCollecting()
    // 总开关关了:马上就会停下、删设备行,❌ 再补一拍心跳去和删除赛跑。
    const settings = readPhoneDeviceSettings(userId)
    if (!settings.enabled && !settings.hostEnabled) return
    // 关掉一组:登记清单立刻改(❌ 等下一拍心跳 —— 助理会在这 30 秒里照旧调);正在跑的,host 在下一次报进度 / 交结果前拦下。
    if (rebuildCapability()) void beat().catch(() => undefined)
  })
  const unsubscribeAuth = observeRendererSession(() => {
    if (isAlive() && embeddedHost) void beat().catch((error: unknown) => log.warn({ error: errorText(error) }, 'phone host auth handoff failed'))
  })
  // 回到前台(多半刚从系统设置里改完权限):先直接重读系统、当场更新页面,清单变了再补一拍心跳。
  // ❌ 只调 beat():上一拍还在路上时会并进那一拍,读到的是去系统设置之前的旧值(模拟器实测:页面多等了一拍心跳才变)。
  const refreshOs = async (readHostStatus = true): Promise<void> => {
    if (!isAlive()) return
    // Boot owns the initial info/OS read and first heartbeat. A foreground refresh must
    // not supersede that read before the device identity and capability can be built.
    await booting
    if (!isAlive() || !await readCurrentOs() || !rebuildCapability()) return
    if (beating) await beating.catch(() => undefined)
    await beat(readHostStatus)
  }

  updateNotice()
  syncCollecting()
  booting = boot()
  const unsubscribeActive = platform.subscribeAppActive?.((active) => {
    if (!isAlive() || active === appActive) return
    appActive = active
    if (!active) return parkHostPoll()
    const alreadyConfigured = hostConfigured
    // The bridge has no cancellable status read. Do not let a pre-foreground
    // reply overwrite a fresh sample or hold it up.
    hostReading = null
    refreshHost()
    armHostPoll()
    // A foreground status refresh already happened above. Its permission
    // re-read may configure the host as well, without repeating that UI read.
    void refreshOs(!alreadyConfigured).catch((error: unknown) => log.warn({ error: errorText(error) }, 'phone os state refresh failed'))
  })

  const current: Session = {
    ownerId: userId,
    delegateNativeStopToAccountClosure: () => { closureOwnsNativeStop = true },
    stop: () => {
      if (!isAlive()) return
      alive = false
      if (heartbeatTimer) clearInterval(heartbeatTimer)
      parkHostPoll()
      unsubscribeSettings()
      unsubscribeAuth()
      unsubscribeActive?.()
      rpcHost?.dispose()
      stopListening?.()
      stopListening = null
      joined = false
      releaseNotice?.()
      releaseNotice = null
      syncCollecting()
      if (activeProvider?.provider === provider) activeProvider = null
      // A WebView/root remount is not a request to cancel native agents. Explicit disconnect,
      // logout or an account switch revokes the host; a same-owner remount reuses it.
      const remainsEnabled = readPhoneDeviceSettings(userId).hostEnabled && getRendererSession()?.user.id === userId
      if (embeddedHost && !remainsEnabled && !closureOwnsNativeStop) {
        stoppingHost = withPhoneHostAuthHandoff(() => nativeAgent.stopHost({ ownerId: userId, clearCredentials: true }))
        void stoppingHost.catch((error: unknown) => log.warn({ error: errorText(error) }, 'phone host stop failed'))
      }
      if (session === current) session = null
      previousSessionDrain = current.drain()
      // 系统权限的读数留着(phoneOsState):设置页关掉总开关之后仍要显示各组「系统给没给」。
      publish(OFF)
    },
    refresh: refreshOs,
    drain: async () => {
      await beforeBoot
      await booting
      await beating?.catch(() => undefined)
      await stoppingHost
    },
  }
  session = current
  return current.stop
}

/** A fresh WebView can find an older native host still alive; the saved opt-out is authoritative. */
export function ensurePhoneAgentHostStopped(userId: string): Promise<void> {
  if (!phoneAgentAvailable()) return Promise.resolve()
  const stopping = withPhoneHostAuthHandoff(() => nativeAgent.stopHost({ ownerId: userId, clearCredentials: true }))
  previousSessionDrain = Promise.all([previousSessionDrain, stopping]).then(() => undefined)
  void previousSessionDrain.catch(() => undefined) // this call's caller reports it; a later boot still waits on it
  return stopping
}

/**
 * The root's stop when this phone is to run nothing. Switches an earlier version left on (phones ran agents then) go off
 * once the native host is down and the device row says so; a failure leaves them, so the next start tries again.
 */
export async function retirePhoneAgentHost(userId: string): Promise<void> {
  await ensurePhoneAgentHostStopped(userId)
  const { enabled, hostEnabled } = readPhoneDeviceSettings(userId)
  if (!enabled && !hostEnabled) return
  if (phoneAgentAvailable()) await nativePhoneActions.setNotificationCollecting({ on: false })
  const deviceId = thisPhoneDeviceId(userId)
  const capabilities = deviceId ? await phoneRowCapabilities(userId, deviceId) : null
  if (deviceId && capabilities) await publishPhoneHostOffline(userId, deviceId, capabilities)
  setPhoneDeviceEnabled(userId, false)
  setPhoneAgentHostEnabled(userId, false)
}

/** 设置页「去授权」回来后:立刻重读系统、重新登记。 */
export async function refreshPhoneDevice(): Promise<void> {
  if (session) {
    await session.refresh()
    return
  }
  // 没在当设备(总开关关着)也要让设置页看到系统的真值。
  await readLatestOs(() => session === null)
}

async function stopPhoneAgentRuntime(userId: string): Promise<void> {
  if (getRendererSession()?.user.id !== userId) throw Object.assign(new Error('Current phone owner changed'), { code: 'wrong_local_owner' })
  const current = session?.ownerId === userId ? session : null
  setPhoneAgentHostEnabled(userId, false)
  current?.stop()
  if (current) await current.drain()
  else if (phoneAgentAvailable()) {
    const stopping = withPhoneHostAuthHandoff(() => nativeAgent.stopHost({ ownerId: userId, clearCredentials: true }))
    previousSessionDrain = stopping
    await stopping
  }
}

export async function enablePhoneAgentHost(userId: string): Promise<void> {
  await resumePhoneAfterAccountClosure(userId, () => setPhoneAgentHostEnabled(userId, true))
}

/** Stop the task host without changing the owner's device-action grants. */
export async function stopPhoneAgentHost(userId: string): Promise<void> {
  const deviceId = thisPhoneDeviceId(userId)
  await stopPhoneAgentRuntime(userId)
  if (!readPhoneDeviceSettings(userId).enabled && deviceId && !await retainPhoneAgentDevice(userId, deviceId)) await chatService.removeDevice(deviceId)
}

/** Keep the real device address for its persisted Agents, without advertising a running host. */
async function retainPhoneAgentDevice(userId: string, deviceId: string): Promise<boolean> {
  if (!phoneAgentAvailable()) return false
  const host = await nativeAgent.hostState({ ownerId: userId })
  if (!host.sessions.length) return false
  if (host.ownerId !== userId || host.deviceId !== deviceId || thisPhoneDeviceId(userId) !== deviceId || getRendererSession()?.user.id !== userId) {
    throw new Error(mobileWorkspaceText('phoneDevice.sessionMismatch'))
  }
  const capabilities = await phoneRowCapabilities(userId, deviceId)
  if (!capabilities) return false
  // A newer user action may already have enabled either endpoint again.
  const settings = readPhoneDeviceSettings(userId)
  if (settings.enabled || settings.hostEnabled) return true
  await publishPhoneHostOffline(userId, deviceId, capabilities)
  return true
}

/** This phone's registered capabilities; null when it has no device row. */
async function phoneRowCapabilities(userId: string, deviceId: string): Promise<object | null> {
  const reply = await identityDb.from('gugu_devices').select('capabilities').eq('user_id', userId).eq('device_id', deviceId).maybeSingle()
  const { data, error }: PostgrestSingleResponse<{ capabilities: unknown } | null> = reply
  if (error) throw new Error(error.message)
  if (!data) return null
  const capabilities = data.capabilities
  if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities) || !('host_kind' in capabilities) || capabilities.host_kind !== 'phone') throw new Error(mobileWorkspaceText('phoneDevice.registrationMismatch'))
  return capabilities
}

async function publishPhoneHostOffline(userId: string, deviceId: string, capabilities: object): Promise<void> {
  if (getRendererSession()?.user.id !== userId) throw new Error(mobileWorkspaceText('phoneDevice.hostAuthChanged'))
  const updated = await identityDb.from('gugu_devices').update({ status: 'offline', updated_at: new Date().toISOString(), capabilities: { ...capabilities, runtimes: [] } }).eq('user_id', userId).eq('device_id', deviceId)
  if (updated.error) throw new Error(updated.error.message)
}

export async function restartPhoneAgentHost(userId: string): Promise<void> {
  await stopPhoneAgentRuntime(userId)
  await enablePhoneAgentHost(userId)
}

/**
 * 断开:停掉。没有任务历史时删除设备行;已有 Agent 的手机保留离线地址,不再公布可运行能力。
 * 删不掉(没网)照样停:心跳一停,2 分钟后库会判它离线。
 */
export async function disconnectPhoneDevice(userId: string): Promise<{ removed: boolean; retainedForHost?: true }> {
  if (readPhoneDeviceSettings(userId).hostEnabled) {
    // Turning off phone data access revokes all groups, while an independently enabled
    // task host keeps its device identity and message endpoint.
    await refreshPhoneDevice()
    return { removed: false, retainedForHost: true }
  }
  const deviceId = thisPhoneDeviceId(userId)
  const current = session
  current?.stop()
  if (current) await current.drain()
  else await ensurePhoneAgentHostStopped(userId)
  if (!deviceId) return { removed: false }
  try {
    if (await retainPhoneAgentDevice(userId, deviceId)) return { removed: false, retainedForHost: true }
    await chatService.removeDevice(deviceId)
    return { removed: true }
  } catch (error) {
    log.warn({ error: errorText(error) }, 'phone device row not removed')
    return { removed: false }
  }
}

/** Closure needs a strict, owner-scoped drain instead of disconnect's best effort. */
export async function quiescePhoneForAccountClosure(ownerId: string): Promise<void> {
  const sameOwner = () => {
    if (getRendererSession()?.user.id !== ownerId) throw Object.assign(new Error('Local phone owner changed'), { code: 'wrong_local_owner' })
  }
  sameOwner()
  const current = session?.ownerId === ownerId ? session : null
  // Capture has already sealed native admission. Its prepare operation owns the
  // native stop proof; ordinary iOS stopHost cannot borrow sealed publication.
  current?.delegateNativeStopToAccountClosure()
  pausePhoneDeviceForAccountClosure(ownerId)
  current?.stop()
  if (current) await current.drain()
  await previousSessionDrain
  sameOwner()
}

/** Only after native reports original-owner local-complete. Auth may already be
 * absent. Native has proved its own stop; settle renderer work without issuing
 * another ordinary stop/retirement or borrowing a later account's publication.
 */
export async function quiesceClosedPhoneOwner(ownerId: string): Promise<void> {
  const sameOwner = () => {
    const current = getRendererSession()?.user.id
    if (current && current !== ownerId) throw Object.assign(new Error('Local phone owner changed'), { code: 'wrong_local_owner' })
  }
  sameOwner()
  const current = session?.ownerId === ownerId ? session : null
  current?.delegateNativeStopToAccountClosure()
  pausePhoneDeviceForAccountClosure(ownerId)
  current?.stop()
  // A rejected boot/heartbeat is settled work. Its error cannot authorize any
  // native release; that proof was already checked before this local-only port.
  if (current) await current.drain().catch(() => undefined)
  await previousSessionDrain.catch(() => undefined)
  sameOwner()
}
// The platform's account-closure bridge and the session coordinator reach these without importing this module.
phoneClosureQuiesceEntry.register(quiescePhoneForAccountClosure)
closedPhoneOwnerQuiesceEntry.register(quiesceClosedPhoneOwner)

export async function withdrawPhoneForAccountClosure(ownerId: string, deviceId: string): Promise<void> {
  const sameOwner = () => {
    if (getRendererSession()?.user.id !== ownerId) throw Object.assign(new Error('Local phone owner changed'), { code: 'wrong_local_owner' })
  }
  sameOwner()
  if (!deviceId.startsWith('phone-') || !deviceId.endsWith(`-${ownerId}`)) throw Object.assign(new Error('Phone closure device mismatch'), { code: 'invalid_scope' })
  await previousSessionDrain
  sameOwner()
  await chatService.removeDevice(deviceId)
  sameOwner()
}
