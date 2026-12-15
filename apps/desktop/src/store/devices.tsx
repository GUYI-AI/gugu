import { serverNow } from '@gugu/core/shared/serverClock'
import { useEffect, useCallback, useMemo, useLayoutEffect } from 'react'
import { chatService } from '../lib/chat'
import { isLifecycleCancellation } from '../lib/authBoundedFetch'
import { isLocalDeviceUnidentified } from '../lib/localDeviceIdentity'
import { rendererLogger } from '../lib/log'
import { partitionPhones, sortDevices } from '../lib/devicesSort'
import { useLocale } from '../i18n'
import { usePhoneHostIdentity } from '../mobile/local-agent/usePhoneHostIdentity'
import { useAuth } from './auth'
import { useChatStore } from './chatContext'
import { DevicesContext } from './devicesContext'
import { directoryDevices as readDirectoryDevices, liveDeviceSessions, publishDirectoryDevices, unlistedOnline, useDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { DEVICE_HEARTBEAT_INTERVAL_MS } from '@gugu/core/shared/enums/deviceModels'
import type { Device } from '@gugu/core/shared/types/chat'
import { readDeviceRevision, type AccountRevisionOperation } from '../lib/account/accountEvents'
import { cachedDevicesAccount, devicesModel, readCachedDevices } from './devicesCache'
import { replica, useReplica } from '../lib/replica'
import { myMounts } from '../lib/groups/groupMounts'
import { refreshStrictly } from '../lib/contactsReplicas'
import { verifySshVersionOnHeartbeat } from '../lib/sshLinkChannel'
import { withSshLinkOnline } from '../lib/sshLinkOnline'
import { useSshLinkProblems, useSshMachineIds } from '../hooks/useSshLinkProblems'
import { desktopIpc } from '../platform/desktopIpc'
import { platform } from '../platform'
import { SERVER_SSH_MACHINES_CHANNELS } from '../../shared/server-ssh-machines'
import {
  cloudComputer,
  cloudComputerPollMs,
  cloudSnapshotOf,
  knownCloudDeviceId,
  useCloudComputer,
  useWakeRefusal,
  withCloudComputerPresence,
} from '../lib/cloudComputer'

// #1749 设备 store：list(chatService.listDevices，含本机 self-merge) + 排序 + durable revision 刷新
// (注册/心跳状态翻转/改名/删除都重拉) + rename/remove 动作。面板与 selector 共用这一份状态。
const devicesLog = rendererLogger('devices')

// Routine heartbeats do not publish directory revisions. Read just the unresolved rows while SSH and the server may disagree.
const sshVersionReports = replica({
  name: 'sshVersionReports',
  scope: 'account',
  read: async (_owner, deviceIds: readonly string[]) => {
    const rows = await chatService.listDevices({ includePhones: true, deviceIds })
    return rows.filter(row => deviceIds.includes(row.device_id))
  },
  fresh: Infinity,
  keep: 0,
  refreshEvery: 30_000,
})

/**
 * @@@unlisted-digest - 在线、但这里读的是它心跳摘要的机器(连不上、第一份列表没到、读失败;unlistedOnline):摘要没人推,
 * 每个心跳周期重读这几台,**只取摘要**,只写到落下那一刻仍在线、仍没有实时列表(同一个 unlistedOnline)的已有行上,
 * 且回包那一行不早于这台已知最新的那一行:缓存行的 last_seen_at 与这台已接受的定时回包的 last_seen_at 取大
 * (服务端随心跳和摘要同一次写下;后者只记在定时器里,❌ 写回缓存行)。不加行、不删行、不碰别的字段
 * (在线与否、名字、能力由修订读负责),所以在途时落下的修订、移除、下线、更新的摘要都不会被回包盖回去,两份回包也不互退。
 * 残留:服务端时间倒退(较早开始、较晚提交的事务,毫秒级;或时钟回拨)期间,较新的摘要会被跳过,直到行时间超过
 * 已接受的时间;修订读或整读会提前纠正。
 */
async function readUnlistedDigests(accepted: Map<string, number>): Promise<void> {
  const ids = unlistedOnline(readDirectoryDevices(), liveDeviceSessions())
  if (ids.length === 0) return
  // Bound to the account asking: an answer after a switch lands nowhere.
  const cache = devicesModel.at()
  let listed: Device[]
  try {
    listed = await chatService.listDevices({ includePhones: true, deviceIds: ids })
  } catch (err) {
    // 下一拍再读;本机还没认出自己时整读会补上(DevicesProvider)。
    if (!isLocalDeviceUnidentified(err) && !isLifecycleCancellation(err)) devicesLog.warn({ err: err instanceof Error ? err.message : String(err) }, 'read unlisted digests failed')
    return
  }
  const read = new Map(listed.map((row) => [row.device_id, row] as const))
  const unlisted = new Set(unlistedOnline(readDirectoryDevices(), liveDeviceSessions()))
  let changed = false
  const rows = readCachedDevices().map((row) => {
    const answer = read.get(row.device_id)
    if (!answer?.session_digest || !row.is_online || !unlisted.has(row.device_id)) return row
    const seen = Date.parse(answer.last_seen_at)
    if (seen < Math.max(Date.parse(row.last_seen_at), accepted.get(row.device_id) ?? -Infinity)) return row
    accepted.set(row.device_id, seen)
    changed = true
    return { ...row, session_digest: answer.session_digest }
  })
  for (const id of accepted.keys()) if (!rows.some((row) => row.device_id === id)) accepted.delete(id)
  if (changed) cache.set(rows)
}

export function DevicesProvider({ children, active = true }: { children: React.ReactNode; active?: boolean }) {
  const { user: authenticatedUser } = useAuth()
  const { subscribeAccountRevision } = useChatStore('subscribeAccountRevision')
  const userId = active ? authenticatedUser?.id ?? null : null
  // 第一帧就用上次那份铺开(读模型的快照),❌ 不是空列表 + 转圈;重读一返回就换成此刻的事实。
  // 界面还不活跃(active=false)时只画、不读。
  const reading = useReplica(devicesModel, [], { read: userId !== null })
  const readError = reading.state === 'error' ? reading.error : reading.state === 'value' ? reading.error : null
  const error = readError?.message ?? null
  const { resolvedLocale } = useLocale()
  const devices = useMemo(() => {
    if (reading.state !== 'value') return []
    return sortDevices(reading.value, resolvedLocale)
  }, [reading, resolvedLocale])
  const loading = userId !== null && reading.state === 'unknown'

  const refresh = useCallback(async () => {
    if (!userId) return
    await devicesModel.refresh()
  }, [userId])

  // 这台电脑在账号的设备里认出自己的那一刻(本机宿主拿到登录、查到自己那一行)再读一次:之前那次读分不出哪行是本机。
  // 订在首读之前:认出若发生在首读途中,这一声不会落空。
  useEffect(() => {
    if (!userId) return
    return platform.subscribeLocalDeviceIdentified?.(() => { void refresh() })
  }, [userId, refresh])

  const cloud = useCloudComputer()
  // 开通、唤醒途中(管家每 3 秒问一次)每问到一次也重读设备列表:新机器第一次出现得快一点(❌ 只等 device_changed)。
  useEffect(() => {
    if (!userId) return
    let asking = false
    return cloudComputer.subscribe([], ({ reading, fetching }) => {
      const answered = asking && !fetching
      asking = fetching
      if (!answered || reading.state !== 'value' || !reading.value.available) return
      if (cloudComputerPollMs(reading.value.snapshot, readCachedDevices()) !== null) void devicesModel.refresh()
    })
  }, [userId])
  const cloudSnapshot = cloudSnapshotOf(cloud)
  const refused = useWakeRefusal(cloudSnapshot)

  // gugu_devices 任何增删改都落账号 revision journal。初始拉取 + durable cursor 覆盖订阅建立前与离线期间的变更。
  // 每条带着是哪一台、是那一行还是它挂在群上的文件夹:只读变了的那一样(心跳每 30 秒一条,❌ 每条都把整个账号重读一遍)。
  // 云电脑睡下 / 醒来,它那一行的在线与否就会翻 ⇒ 顺带再问一次管家(❌ 让它拖住设备列表的游标)。
  const applyDeviceRevisions = useCallback(async (operations: readonly AccountRevisionOperation[]) => {
    if (!userId) return
    // Bound to the account asking: rows that answer after a switch do not land in the next account's list.
    const cache = devicesModel.at()
    const changed = new Set<string>()
    const removed = new Set<string>()
    for (const operation of operations) {
      const key = readDeviceRevision(operation.payload)
      if (key.removed) removed.add(key.deviceId)
      else if (key.row) changed.add(key.deviceId)
    }
    if (changed.size === 0 && removed.size === 0) return
    let listed: Device[]
    try {
      listed = changed.size > 0 ? await chatService.listDevices({ includePhones: true, deviceIds: [...changed] }) : []
    } catch (err) {
      // 与整读同一条:本机还没认出自己时不算失败,认出那一刻会整读一次(上面)。
      if (isLocalDeviceUnidentified(err)) return
      if (!isLifecycleCancellation(err)) devicesLog.error({ err: err instanceof Error ? err.message : String((err as { message?: unknown } | null)?.message ?? err) }, 'read changed devices failed')
      // 这几台单独读不到:整份再读一次,还读不到由日志的重试钟接着读。
      return refreshStrictly(devicesModel)
    }
    // 那几台此刻的样子(没读回来的 = 已经不在了);其余各台原样。
    const fresh = listed.filter((row) => changed.has(row.device_id))
    const kept = readCachedDevices().filter((row) => !changed.has(row.device_id) && !removed.has(row.device_id))
    const rows = [...kept, ...fresh]
    cache.set(rows)
    if (removed.size > 0) void desktopIpc()?.invoke(SERVER_SSH_MACHINES_CHANNELS.reconcile, { owner: userId, present: rows.map((row) => row.device_id) }).catch(() => undefined)
  }, [userId])
  // The feed of `devices` (fresh: Infinity) starts with the account: starting over rows held as current reads them once
  // (what changed while nobody listened, e.g. the shell was inactive). Rows kept from before are stale: the mount reads them.
  useEffect(() => {
    const held = devicesModel.peek()
    if (userId && held.state === 'value' && !held.stale && !devicesModel.isFetching()) void devicesModel.refresh()
  }, [userId])
  useEffect(() => {
    if (!userId) return
    return subscribeAccountRevision('device_changed', (operations) => {
      // 只有可能牵动云电脑的那几条才去问管家:它自己那一行(睡下 / 醒来)、新出现或被移除的一台(开通 / 销毁)。
      // 别的电脑每 30 秒一次的心跳摘要 ❌ —— 忙账号六七台机器,每次心跳都多一发管家请求。
      const cloudDeviceId = knownCloudDeviceId()
      const known = new Set(readCachedDevices().map((row) => row.device_id))
      const keys = operations.map((operation) => readDeviceRevision(operation.payload))
      if (keys.some((key) => key.removed || key.deviceId === cloudDeviceId || !known.has(key.deviceId))) void cloudComputer.refresh()
      const mounts = keys.some((key) => key.mounts || key.removed)
      return Promise.all([applyDeviceRevisions(operations), mounts ? refreshStrictly(myMounts) : undefined]).then(() => undefined)
    })
  }, [userId, applyDeviceRevisions, subscribeAccountRevision])

  const rename = useCallback(async (deviceId: string, label: string) => {
    await chatService.renameDevice(deviceId, label)
    await refresh()
  }, [refresh])

  const remove = useCallback(async (deviceId: string, options: { cascade?: boolean } = {}) => {
    await chatService.removeDevice(deviceId, options)
    await refresh()
  }, [refresh])

  // #6264 这台电脑用远程 SSH 添加的机器(清单随装上 / 移除一台跟着变):在不在线只看 SSH 设备连接(❌ 看咕咕云心跳),
  // 侧栏、选择器、设置 → 设备同一个说法。别的机器照常读心跳。
  const sshMachineIds = useSshMachineIds()
  const linkProblems = useSshLinkProblems()
  const pendingVersions = devices.filter(device => {
    const reason = linkProblems.get(device.device_id)
    return reason === 'outdated' || reason === 'updateFailed'
  }).map(device => device.device_id).sort()
  const reports = useReplica(sshVersionReports, userId && pendingVersions.length ? [pendingVersions] : null)
  const heartbeats = reports.state === 'value' && !reports.error ? reports.value : null
  useEffect(() => {
    if (!heartbeats || !userId || cachedDevicesAccount() !== userId) return
    const current = readCachedDevices()
    const newer = new Map(heartbeats.map(row => [row.device_id, row]))
    const rows = current.map(device => {
      const report = newer.get(device.device_id)
      if (!report || Date.parse(report.last_seen_at) <= Date.parse(device.last_seen_at)) return device
      // Keep concurrent edits and the projects read separately from this heartbeat.
      return { ...device, last_seen_at: report.last_seen_at, status: report.status, is_online: report.is_online, capabilities: report.capabilities }
    })
    if (rows.some((row, index) => row !== current[index])) devicesModel.set([], rows)
  }, [userId, heartbeats])
  useEffect(() => {
    if (!userId || cachedDevicesAccount() !== userId || reading.state !== 'value' || reading.stale || reading.error) return
    for (const device of reading.value) {
      const problem = linkProblems.get(device.device_id)
      if (problem === 'outdated' || problem === 'updateFailed') {
        void verifySshVersionOnHeartbeat(device).catch(err => {
          devicesLog.warn({ deviceId: device.device_id, err: String(err) }, 'could not verify reported SSH server protocol')
        })
      }
    }
  }, [userId, reading, linkProblems])
  // #7199 云电脑那一行补上「休眠中 / 正在唤醒 / 运行中」;状态不参与排序,顺序沿用上面那一次。
  const listedHere = useMemo(
    () =>
      withCloudComputerPresence(
        // SSH list not read yet (first run only: it is kept across restarts): each row shows its own cloud heartbeat (its value, not a default).
        sshMachineIds ? withSshLinkOnline(devices, sshMachineIds, linkProblems) : devices,
        cloudSnapshot,
        serverNow(),
        refused?.deviceId ?? null,
      ),
    [devices, sshMachineIds, linkProblems, cloudSnapshot, refused?.deviceId],
  )

  // #7199 手机(只被调动作,不是运行位置)单独一份:设置 → 设备列它,「在哪跑」、侧栏、各处机器选择只读 machines。
  // 在手机上,这台手机自己那一行标成本机。
  const { ios, deviceId: thisPhoneId } = usePhoneHostIdentity(userId)
  const { machines, phones } = useMemo(() => partitionPhones(listedHere, thisPhoneId, ios), [listedHere, thisPhoneId, ios])
  const directoryDevices = useMemo(() => [...machines, ...phones], [machines, phones])
  // 布局期发布:头像角标、收回着与否从这份读,首帧就要是这份,❌ 先画一帧旧的再翻。
  useLayoutEffect(() => { publishDirectoryDevices(directoryDevices) }, [directoryDevices])

  // 有这类机器时才有定时器(读到实时列表或下线就不在其中);第一次读在一个周期之后:❌ 挂在启动、切群、回前台上。
  const unlisted = useDeviceSessions((live) => userId ? unlistedOnline(directoryDevices, live).length > 0 : false)
  useEffect(() => {
    if (!unlisted) return
    // 这台已接受的定时回包时间:换号、登出、这类机器没了时跟着丢。
    const accepted = new Map<string, number>()
    const timer = setInterval(() => { void readUnlistedDigests(accepted) }, DEVICE_HEARTBEAT_INTERVAL_MS)
    return () => { clearInterval(timer) }
  }, [unlisted, userId])

  const listBoundAgents = useCallback(async (deviceId: string) => chatService.listAgentsOnDevice(deviceId), [])

  // A fresh value on every provider render re-rendered every device reader (sidebar, composer, contacts sections) even when
  // the render changed nothing they read.
  const value = useMemo(
    () => ({ devices: machines, phones, loading, error, refresh, rename, remove, listBoundAgents }),
    [machines, phones, loading, error, refresh, rename, remove, listBoundAgents],
  )
  return <DevicesContext.Provider value={value}>{children}</DevicesContext.Provider>
}
