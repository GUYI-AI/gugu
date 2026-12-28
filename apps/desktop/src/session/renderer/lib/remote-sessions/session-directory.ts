import { useEffect, useSyncExternalStore } from 'react'
import { isDeepEqual } from '@gugu/session-shared'
import type { Device } from '@gugu/core/shared/types/chat'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import type {
  SessionpageProjectSummary,
  SessionpageSessionSummary,
} from '@gugu/session-core/session-record/contract'
import { sessionListFromDigest, startSessionListSync, type SessionListSync, type SessionpageSessionListClient } from './session-list-sync'
import { useSelect, type Readable, type SelectStore } from '@/lib/selectStore'
import { platform } from '@/platform'
import type { ContactsContextValue } from '@/store/contactsContext'
import type { DevicesContextValue } from '@/store/devicesContext'
import { log } from '@renderer/utils/logger'

/**
 * 跨机器的会话目录:每台机器上有哪些会话(行上带 agent 的 id)。手机与桌面共用这一份。
 * @@@one-sync-per-device - 一个窗口里每台机器只有一条会话列表订阅,由这里持有(syncDeviceSessions):谁要哪台机器
 * (桌面壳要本机,remote-hosts-store 要连上的远端,手机看管根要在线机器)只说要,读的人一律读目录。
 * ❌ 使用方自己起 startSessionListSync:两条订阅就是两份读数,宿主那边也多算一份。
 * 离线机器读心跳摘要,读时现算,❌ 另存。
 */
export type DeviceSessions = {
  projects: readonly SessionpageProjectSummary[]
  sessions: readonly SessionpageSessionSummary[]
  /** 本地底稿,还没对过账:❌ 拿它比提醒、画页头。 */
  cached: boolean
  loading: boolean
  error: string | null
  /** Current transport evidence; a heartbeat alone cannot keep a working row live. */
  connected?: boolean
  /** The device's reachability; cached session readings do not supply this fact. */
  hostOnline?: boolean
  /** When the device last gave its list (a disconnected machine's header says how old its rows are). */
  listedAt?: number
}

export type SessionDirectoryRow = { deviceId: string; session: SessionpageSessionSummary }

const EMPTY: DeviceSessions = { projects: [], sessions: [], cached: true, loading: true, error: null, connected: false }

// Shell and session renderer can be separate module graphs in the same document.
// Keep the single directory and its subscribers on that document, not in either bundle.
type DirectoryRetry = { ownerId: string; run: () => void | Promise<void> }
type DeviceSync = { sync: SessionListSync; holders: Set<() => boolean> }
type DirectoryState = { store?: DevicesContextValue; contacts?: SelectStore<ContactsContextValue>; devices: readonly Device[]; live: Readonly<Record<string, DeviceSessions>>; listeners: Set<() => void>; retries: Map<string, DirectoryRetry>; syncs: Map<string, DeviceSync>; stopForeground: (() => void) | null; phoneReaders: number; demandListeners: Set<() => void> }
const DIRECTORY_KEY = '__GUGU_SESSION_DIRECTORY__' as const
const newDirectory = (): DirectoryState => ({ devices: [], live: {}, listeners: new Set(), retries: new Map(), syncs: new Map(), stopForeground: null, phoneReaders: 0, demandListeners: new Set() })
const fallback = newDirectory()
function directoryState(): DirectoryState {
  if (typeof window === 'undefined') return fallback
  const host = window as Window & { [DIRECTORY_KEY]?: DirectoryState }
  const state = host[DIRECTORY_KEY] ??= newDirectory()
  state.retries ??= new Map()
  state.syncs ??= new Map()
  state.stopForeground ??= null
  state.phoneReaders ??= 0
  state.demandListeners ??= new Set()
  return state
}

/**
 * Keep this device's session list live in the directory while the caller holds it; the last release stops the
 * subscription. `route` is how to reach it (`'local'` for this machine's own host). `owns` guards writes from a sync
 * whose caller no longer owns the directory (account switched before its effect cleaned up).
 */
export function syncDeviceSessions(
  deviceId: string,
  client: SessionpageSessionListClient,
  { route = deviceId, owns = () => true }: { route?: string; owns?: () => boolean } = {},
): () => void {
  const state = directoryState()
  // Held before the sync starts: its first list can arrive before startSessionListSync returns.
  const holder = () => owns()
  let held = state.syncs.get(deviceId)
  if (held) held.holders.add(holder)
  else {
    const holders = new Set([holder])
    // Written while any holder still owns the directory: the one that started the sync may have let go.
    const write = (patch: Partial<DeviceSessions>) => { if ([...holders].some((one) => one())) updateDeviceSessions(deviceId, patch) }
    const sync = startSessionListSync(client, route, {
      onList: ({ projects, sessions }) => write({ projects, sessions, cached: false, connected: true, listedAt: Date.now() }),
      onLoading: (loading) => write({ loading }),
      onLink: (connected) => write({ connected }),
      onError: (error) => {
        if (error) log.warn('Session list read failed', { deviceId, error })
        write({ error, ...(error ? { connected: false } : {}) })
      },
    })
    held = { sync, holders }
    state.syncs.set(deviceId, held)
    if (!state.stopForeground) state.stopForeground = reconnectOnForeground()
  }
  const mine = held
  return () => {
    if (!mine.holders.delete(holder) || mine.holders.size > 0 || state.syncs.get(deviceId) !== mine) return
    state.syncs.delete(deviceId)
    mine.sync.stop()
    if (state.syncs.size === 0) { state.stopForeground?.(); state.stopForeground = null }
  }
}

/**
 * Back in the foreground every sync starts over (new subscription, full list; alerts compare across the gap). A
 * backgrounded page's timers stop and the host drops a subscription whose keep-alive lapsed. Both signals are heard:
 * web pages only get visibilitychange, and Android's background watch keeps the page "visible", so only App resume fires.
 */
function reconnectOnForeground(): () => void {
  const reconnectAll = (): void => { for (const { sync } of directoryState().syncs.values()) void sync.reconnect() }
  const onVisible = (): void => { if (document.visibilityState === 'visible') reconnectAll() }
  document.addEventListener('visibilitychange', onVisible)
  const stopApp = platform.subscribeAppForeground(reconnectAll, (error) => log.warn('App foreground subscription failed', { error: String(error) }))
  return () => { document.removeEventListener('visibilitychange', onVisible); stopApp() }
}

/** A device synchronizer of another kind (phone hosts poll) registers how to retry it; subscribed devices retry their own sync. */
export function registerDeviceSessionsRetry(ownerId: string, deviceId: string, run: DirectoryRetry['run']): () => void {
  const retries = directoryState().retries
  const entry = { ownerId, run }
  retries.set(deviceId, entry)
  return () => { if (retries.get(deviceId) === entry) retries.delete(deviceId) }
}

export async function retryPublishedDeviceSessions(deviceId: string): Promise<boolean> {
  const state = directoryState()
  const run = state.syncs.get(deviceId)?.sync.reconnect ?? state.retries.get(deviceId)?.run
  if (!run) return false
  await run()
  const reading = state.live[deviceId]
  return Boolean(reading && !reading.error && !reading.loading)
}

function publish(next: Readonly<Record<string, DeviceSessions>>): void {
  const state = directoryState()
  state.live = next
  for (const listener of state.listeners) listener()
}

export function updateDeviceSessions(deviceId: string, patch: Partial<DeviceSessions>): void {
  const live = directoryState().live
  const next = { ...(live[deviceId] ?? EMPTY), ...patch }
  // Equal polls preserve the directory and subscriber snapshots, regardless of JSON key order.
  if (live[deviceId] && isDeepEqual(live[deviceId], next)) return
  publish({ ...live, [deviceId]: next })
}

/** Explicit summary consumers, such as the member picker, retain phone reads.
 * Account task panes do not retain this directory; the last consumer releases it. */
function requestPhoneSessionDirectory(): () => void {
  const state = directoryState()
  state.phoneReaders += 1
  if (state.phoneReaders === 1) for (const listener of state.demandListeners) listener()
  let released = false
  return () => {
    if (released) return
    released = true
    state.phoneReaders -= 1
    if (state.phoneReaders === 0) for (const listener of state.demandListeners) listener()
  }
}

function phoneSessionDirectoryRequested(): boolean { return directoryState().phoneReaders > 0 }
function subscribePhoneSessionDirectory(listener: () => void): () => void {
  const listeners = directoryState().demandListeners
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function usePhoneSessionDirectoryRequested(): boolean {
  return useSyncExternalStore(subscribePhoneSessionDirectory, phoneSessionDirectoryRequested)
}
export function usePhoneSessionDirectory(): void { useEffect(requestPhoneSessionDirectory, []) }

/** The shell publishes its existing account device list across the two React roots. No workspace capability is implied. */
export function publishDirectoryDevices(devices: readonly Device[]): void {
  const state = directoryState()
  if (state.devices === devices) return
  state.devices = devices
  for (const listener of state.listeners) listener()
}

export function directoryDevices(): readonly Device[] {
  return directoryState().devices
}

export function useDirectoryDevices(): readonly Device[] {
  return useSyncExternalStore(subscribeDeviceSessions, directoryDevices)
}

/** The shell's DevicesProvider value, for the session page's own React root (its App provides DevicesContext again). */
export function publishDevicesStore(store: DevicesContextValue): void {
  const state = directoryState()
  if (state.store === store) return
  state.store = store
  for (const listener of state.listeners) listener()
}

export function useShellDevicesStore(): DevicesContextValue | undefined {
  return useSyncExternalStore(subscribeDeviceSessions, () => directoryState().store)
}

/** The shell's contacts store, for the session page's own React root, as its devices are. */
export function publishContactsStore(store: SelectStore<ContactsContextValue>): void {
  const state = directoryState()
  if (state.contacts === store) return
  state.contacts = store
  for (const listener of state.listeners) listener()
}

export function useShellContactsStore(): SelectStore<ContactsContextValue> | undefined {
  return useSyncExternalStore(subscribeDeviceSessions, () => directoryState().contacts)
}

/** Each synchronizer removes only the device it owns; computer cleanup must preserve phone summaries. */
export function removeDeviceSessions(deviceId: string): void {
  const live = directoryState().live
  if (!(deviceId in live)) return
  const { [deviceId]: _removed, ...remaining } = live
  publish(remaining)
}

/** 只留在线机器的格;在线的留着,重订期间页面不闪空。 */
export function retainDeviceSessions(deviceIds: readonly string[]): void {
  const live = directoryState().live
  const keep = Object.entries(live).filter(([id]) => deviceIds.includes(id))
  if (keep.length !== Object.keys(live).length) publish(Object.fromEntries(keep))
}

/** 不经 React 读与订(桌面的 MobX store 用)。 */
export function liveDeviceSessions(): Readonly<Record<string, DeviceSessions>> {
  return directoryState().live
}

export function subscribeDeviceSessions(listener: () => void): () => void {
  const listeners = directoryState().listeners
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useLiveDeviceSessions(): Readonly<Record<string, DeviceSessions>> {
  return useSyncExternalStore(subscribeDeviceSessions, liveDeviceSessions)
}

const directoryReadable: Readable<Readonly<Record<string, DeviceSessions>>> = { get: liveDeviceSessions, subscribe: subscribeDeviceSessions }

/**
 * What `select` derives from the directory, re-rendering only when that changes (@@@select-store): a running session
 * republishes its row with every streamed chunk (its preview), and a reader of one field of it must not follow.
 */
export function useDeviceSessions<S>(select: (live: Readonly<Record<string, DeviceSessions>>) => S): S {
  return useSelect(directoryReadable, select, isDeepEqual)
}

/**
 * 一台机器上的项目与会话:读到了那台机器此刻的就是它;没读到(离线、刚开还在读、一时连不上)就是它**自己上报过的那份** ——
 * 会话照心跳摘要,项目照账号上记着的那份(#113)列全(❌ 只列摘要里碰巧有会话的那几个;摘要里的会话所在的项目账号上
 * 没有,也照样列出,会话不能没有归处)。电脑的「上次的样子」只有这一份:设备行连同摘要本来就跟着设备列表存在本地,
 * ❌ 再另存一份会话底稿。在线时这一份标 cached(还没对过账,❌ 冒充此刻),读的进度与错误照实带上。
 */
export function deviceSessionsOf(device: Device, liveSessions: Readonly<Record<string, DeviceSessions>>): DeviceSessions {
  const live = liveSessions[device.device_id]
  if (device.is_online && live && (!live.cached || isPhoneDevice(device))) return { ...live, hostOnline: true }
  // 手机的目录由手机自己的记录铺(usePhoneAgentDirectory):摘要里没有 chatId(继续真实 DM 的地址),离线也照那一份。
  // 状态由行所在机器的在线信号决定,不把旧的 working 当此刻正在运行;完整 workspace 时间线仍然 unsupported。
  if (!device.is_online && isPhoneDevice(device) && live) return { ...live, cached: true, loading: false, error: null, hostOnline: false }
  const digest = sessionListFromDigest(device.session_digest, device.is_online)
  // A row restored from the last run carries no digest: its sessions are not known until the devices read lands.
  const digestKnown = device.session_digest !== undefined
  return device.is_online
    ? { ...digest, cached: true, loading: live?.loading ?? true, error: live?.error ?? null, hostOnline: true }
    : { ...digest, cached: false, loading: !digestKnown, error: null, hostOnline: false }
}

/** 全部机器的行;地址是行上的机器,❌ 人进的是哪台。 */
export function directoryRows(devices: readonly Device[], liveSessions: Readonly<Record<string, DeviceSessions>>): SessionDirectoryRow[] {
  return devices.flatMap((device) =>
    deviceSessionsOf(device, liveSessions).sessions.map((session) => ({ deviceId: device.device_id, session })))
}

/**
 * Every session this person has anywhere, this machine included: the published devices' rows, then each device's live
 * list. The two overlap on purpose — a device's list can arrive before the device itself is published (this machine's
 * own does, useLocalSessionDirectory), and a session missing from the directory for that moment is read as a session
 * whose agent has no identity. Readers that want one session take the first match.
 */
export function allDirectoryRows(): SessionDirectoryRow[] {
  const live = liveDeviceSessions()
  const current = Object.entries(live).flatMap(([id, value]) => value.sessions.map((session) => ({ deviceId: id, session })))
  return [...directoryRows(directoryDevices(), live), ...current]
}

/**
 * 这一行点不点得开(手机任务 tab 的行与 `gugu.showSession` 同一条):那台机器认得它(`supported`),或报了它的
 * 记录状态(新宿主,spec session-always-openable)。离线机器的行来自心跳摘要,两样都没有 ⇒ 点不开。
 */
export function rowOpens(session: SessionpageSessionSummary): boolean {
  return session.supported || session.recordState !== undefined || !!session.nativeInputVersion
}

/**
 * 这条会话在目录里的那一行(手机任务 tab 点它进的就是这一行)。哪台都没列它时,给出没读到的那几台(在线却还在载、
 * 载失败):一台都没有 = 它不在这个人的任何一台机器上。`gugu.showSession` 在手机上按它答。
 */
export function listedSession(
  devices: readonly Device[],
  liveSessions: Readonly<Record<string, DeviceSessions>>,
  sessionId: string,
): { row: SessionDirectoryRow } | { unread: string[] } {
  const row = directoryRows(devices, liveSessions).find(({ session }) => session.conversationId === sessionId)
  return row ? { row } : { unread: unreadDevices(devices, liveSessions) }
}

/** The machines whose list is not read yet (online, still loading or failed): a session missing from the rest may be on one. */
export function unreadDevices(devices: readonly Device[], liveSessions: Readonly<Record<string, DeviceSessions>>): string[] {
  return devices.filter((device) => {
    if (!device.is_online) return false
    const listed = liveSessions[device.device_id]
    return !listed || listed.loading || listed.error !== null
  }).map((device) => device.label)
}

