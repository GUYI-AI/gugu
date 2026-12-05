import { parseSessionBootFailures } from '../shared/sessionBootTasks'
import { parseVersionRequestOutcome } from '../shared/serverVersionOutcome'
/**
 * #6264「设置 → 设备」每一行要写清楚的那几件事:这是一台什么机器(桌面 / 咕咕 server)、什么系统、
 * 什么架构、它自己的升级走到哪一步了。由那台机器自己随心跳报(心跳是 gugu_devices 行的唯一写者),
 * 放进 capabilities 这一格 jsonb —— 老宿主不报就是「不知道」,界面按缺席处理,❌ 不补默认值冒充事实。
 *
 * 纯函数与读盘分开:判定逻辑(系统名怎么拼、升级状态文件怎么读、多旧算过期)全部可单测;
 * 读 /etc/os-release、读状态文件这两件 IO 由 resolveDeviceHostInfo 注入。
 */
import { readFileSync, statfsSync } from 'node:fs'
import { arch as osArch, homedir as osHomedir, platform as osPlatform, release as osRelease } from 'node:os'
import { join } from 'node:path'
import { assistantHomeKind } from '../shared/assistantPolicy'
import type { DeviceHostInfo, DeviceServerDisk, DeviceServerRollback, DeviceServerUpdate } from '../shared/types/deviceHost'
import { MIN_CLIENT_PROTOCOL, REMOTE_PROTOCOL_VERSION, SERVER_ACTIVITY_STALE_MS } from './serverMachineHealth'
import { readServerConnectVia } from './serverConnectVia'
import { tunnelActiveAt, tunnelRelayUp } from './remoteTunnel'

/**
 * 咕咕 server 的守护进程把「升级走到哪了」写在这里(`<GUGU_SERVER_HOME>/data/` 下,
 * 见 apps/desktop/electron/server/server-updater.ts);每个账号的进程随心跳把它报上去。
 */
export const SERVER_UPDATE_STATE_FILE = 'server-update.json'

/** #6264 升级看门狗把「新版本没站稳、已退回」写在这里(apps/desktop/electron/server/server-upgrade-guard.ts)。 */
export const SERVER_ROLLBACK_FILE = 'server-rollback.json'
/** 退回这件事报多久:一周内还值得让人知道一声,再久就是旧闻。 */
const SERVER_ROLLBACK_REPORT_MS = 7 * 24 * 60 * 60 * 1000
/**
 * #6264 守护进程每 30 秒写一次自己的版本与起始时刻(server-upgrade-guard.ts 的 writeSupervisorHealth)。
 * 账号进程钉在和桌面匹配的那一版上,自己的版本说明不了守护进程跑的是哪一版 —— 要知道就读这一份。
 */
export const SUPERVISOR_HEALTH_FILE = 'supervisor-health.json'

/** 「下载中」最多这么久不更新就当它已经不在下载了(守护进程可能半路没了)。 */
const SERVER_UPDATE_DOWNLOADING_STALE_MS = 2 * 60 * 60 * 1000
/** 「就绪、等空闲」每 30 秒续写一次;超过这么久没续写 = 守护进程已不在等,不再报。 */
const SERVER_UPDATE_READY_STALE_MS = 10 * 60 * 1000
/** #6264「更新没成功」守护进程每分钟续写;同样超过这么久没续写 = 它已不在,不再报。 */
const SERVER_UPDATE_FAILED_STALE_MS = SERVER_UPDATE_READY_STALE_MS

/** darwin 内核主版本 → macOS 版本号。20→11(Big Sur)… 24→15;25 起苹果把版本号跳到 26(Tahoe)。 */
function macosVersionFromDarwin(release: string): string | null {
  const major = Number(release.split('.')[0])
  if (!Number.isInteger(major) || major < 20) return null
  return String(major >= 25 ? major + 1 : major - 9)
}

/** /etc/os-release 里的 PRETTY_NAME(`Ubuntu 22.04.5 LTS`);没有就退回 NAME + VERSION_ID。 */
function linuxNameFromOsRelease(text: string): string | null {
  const fields = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Z_]+)=(.*)$/)
    if (!match) continue
    fields.set(match[1], match[2].trim().replace(/^(["'])(.*)\1$/, (_, quote: string, body: string) => quote === '"' ? body.replace(/\\([\\"$`])/g, '$1') : body))
  }
  const pretty = fields.get('PRETTY_NAME')
  if (pretty) return pretty
  const name = fields.get('NAME')
  if (!name) return null
  const version = fields.get('VERSION_ID')
  return version ? `${name} ${version}` : name
}

/** 给人看的系统名。认不出就 undefined(界面退回平台名),❌ 拿内核版本串冒充系统名。 */
export function describeOsName(input: { platform: string; release: string; osReleaseText: string | null }): string | undefined {
  if (input.platform === 'darwin') {
    const version = macosVersionFromDarwin(input.release)
    return version ? `macOS ${version}` : 'macOS'
  }
  if (input.platform === 'linux') {
    return (input.osReleaseText && linuxNameFromOsRelease(input.osReleaseText)) || 'Linux'
  }
  if (input.platform === 'win32') return 'Windows'
  return undefined
}

function readRecord<T extends object>(text: string): T | undefined {
  try {
    const value: unknown = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as T
  } catch { /* An unreadable record must not interrupt the device heartbeat. */ }
}

/** Read a current, well-formed supervisor update. */
// Do not let corrupt or stale update state fail the heartbeat; it would show a reachable machine as offline.
export function parseServerUpdateState(text: string, nowMs: number, activityText?: string | null): DeviceServerUpdate | null {
  const data = readRecord<{ state?: unknown; version?: unknown; at?: unknown; reason?: unknown; cause?: unknown }>(text)
  if (!data) return null
  if (data.state !== 'downloading' && data.state !== 'ready' && data.state !== 'switching' && data.state !== 'failed') return null
  if (typeof data.version !== 'string' || !data.version) return null
  if (typeof data.at !== 'number' || !Number.isFinite(data.at)) return null
  const age = nowMs - data.at
  const limit =
    data.state === 'downloading' ? SERVER_UPDATE_DOWNLOADING_STALE_MS : data.state === 'failed' ? SERVER_UPDATE_FAILED_STALE_MS : SERVER_UPDATE_READY_STALE_MS
  if (age > limit) return null
  const update: DeviceServerUpdate = { state: data.state, version: data.version }
  if (data.state === 'failed' && (data.cause === 'boot' || data.reason === 'boot-failed')) update.reason = 'boot-failed'
  if (data.state === 'ready' && activityText) {
    const busy = readBusyAgents(activityText, nowMs)
    if (busy !== undefined) update.busy_agents = busy
  }
  return update
}

function readBusyAgents(text: string, nowMs: number): number | undefined {
  const { at, busyAgents } = readRecord<{ at?: unknown; busyAgents?: unknown }>(text) ?? {}
  const age = typeof at === 'number' ? nowMs - at : NaN
  if (age >= 0 && age < SERVER_ACTIVITY_STALE_MS && typeof busyAgents === 'number'
    && Number.isSafeInteger(busyAgents) && busyAgents >= 0) return busyAgents
}

/** Read a watchdog rollback that still describes the current supervisor version. */
// The account process is pinned to the desktop version and cannot tell whether the supervisor actually rolled back.
export function parseServerRollback(text: string, nowMs: number, supervisorVersion: string | undefined): DeviceServerRollback | null {
  const record = readRecord<{ version?: unknown; restored?: unknown; at?: unknown; lastOutcome?: { kind?: unknown; bad?: unknown; back?: unknown; at?: unknown } }>(text)
  if (!record) return null
  const last = record.lastOutcome
  const data = last?.kind === 'rolledBack' ? { version: last.bad, restored: last.back, at: last.at } : record
  if (typeof data.version !== 'string' || !data.version || typeof data.restored !== 'string' || !data.restored) return null
  if (typeof data.at !== 'number' || !Number.isFinite(data.at) || nowMs - data.at > SERVER_ROLLBACK_REPORT_MS) return null
  // The currently running supervisor has moved on; the old rollback no longer describes this device.
  if (supervisorVersion && supervisorVersion !== data.restored) return null
  return { version: data.version, restored: data.restored }
}

/** 数据目录所在的盘还剩多少(给非 root 用户用的那部分)。读不到 ⇒ null。 */
function readDiskSpace(dir: string, statfs: (dir: string) => { bavail: number | bigint; blocks: number | bigint; bsize: number | bigint }): DeviceServerDisk | null {
  try {
    const stats = statfs(dir)
    const bsize = Number(stats.bsize)
    const free = Number(stats.bavail) * bsize
    const total = Number(stats.blocks) * bsize
    if (!Number.isFinite(free) || !Number.isFinite(total) || total <= 0) return null
    return { free_bytes: Math.max(0, free), total_bytes: total }
  } catch {
    return null
  }
}

type DeviceHostInfoDeps = {
  platform?: () => string
  release?: () => string
  arch?: () => string
  readText?: (path: string) => string | null
  nowMs?: () => number
  /** 这个进程的 uid(POSIX);Windows 没有 = undefined。 */
  uid?: () => number | undefined
  statfs?: (dir: string) => { bavail: number | bigint; blocks: number | bigint; bsize: number | bigint }
  /** 远程隧道的中转此刻通不通(账号进程里的端点报,见 cloud/remoteTunnel.ts)。 */
  tunnelRelayUp?: () => boolean
  /** 隧道 / 直连上最近一次有真流量的时刻(账号进程记,见 cloud/remoteTunnel.ts);没有 = null。 */
  tunnelActiveAt?: () => string | null
  homedir?: () => string
}

const defaultReadText = (path: string): string | null => {
  try { return readFileSync(path, 'utf8') } catch { return null }
}

let cachedOsName: { key: string; value: string | undefined } | null = null

/** 系统名一个进程里不会变,只算一次(os-release 读盘只做一次)。 */
function osNameOnce(platform: string, release: string, readText: (path: string) => string | null): string | undefined {
  const key = `${platform}:${release}`
  if (cachedOsName?.key === key) return cachedOsName.value
  const value = describeOsName({
    platform,
    release,
    osReleaseText: platform === 'linux' ? (readText('/etc/os-release') ?? readText('/usr/lib/os-release')) : null,
  })
  cachedOsName = { key, value }
  return value
}

/** Build the device heartbeat, with supervisor state only on server hosts. */
export function resolveDeviceHostInfo(env: NodeJS.ProcessEnv = process.env, deps: DeviceHostInfoDeps = {}): DeviceHostInfo {
  const readText = deps.readText ?? defaultReadText
  const platform = (deps.platform ?? osPlatform)()
  const isServer = env.GUGU_SERVER_MODE === '1'
  const info: DeviceHostInfo = {
    host_kind: isServer ? 'server' : 'desktop',
    arch: (deps.arch ?? osArch)(),
    remote_protocol: REMOTE_PROTOCOL_VERSION,
    min_client_protocol: MIN_CLIENT_PROTOCOL,
    task_annotations: 1,
  }
  const osName = osNameOnce(platform, (deps.release ?? osRelease)(), readText)
  if (osName) info.os_name = osName
  const homeDir = (deps.homedir ?? osHomedir)()
  if (homeDir) info.home_dir = homeDir
  if (!isServer) return info
  // #6264 Surface root hosting in the device list because agents then run as administrators and can modify the machine.
  if ((deps.uid ?? (() => process.getuid?.()))() === 0) info.runs_as_root = true
  const assistant = assistantHomeKind(env)
  // #7199 Publish the assistant role with the device row. Waiting for the control plane once exposed the machine name.
  if (assistant === 'cloud') info.assistant_home = true
  if (assistant === 'computer' && platform === 'linux' && (info.arch === 'x64' || info.arch === 'arm64')) info.assistant_home_setup = 1
  const home = env.GUGU_SERVER_HOME?.trim()
  if (home) addInstallation(home)
  return info

  function addInstallation(home: string) {
    const nowMs = (deps.nowMs ?? Date.now)()
    // The account directory holds session diagnostics, never an independent update state.
    const accountDir = env.GUGU_TASK_HOST_USER_DATA?.trim()
    const text = readText(join(home, 'data', SERVER_UPDATE_STATE_FILE))
    const activityText = accountDir ? readText(join(accountDir, 'activity.json')) : null
    const update = text ? parseServerUpdateState(text, nowMs, activityText) : null
    if (update && !(update.state === 'ready' && update.version === env.GUGU_APP_VERSION)) info.server_update = update
    try {
      const outcome = parseVersionRequestOutcome(JSON.parse(text ?? '{}').lastOutcome)
      if (outcome) info.server_update_outcome = outcome
    } catch { /* An unavailable outcome is not an active update or a failed heartbeat. */ }
    addBootDiagnostics()
    // Report disk space available to the account user on the server's data volume.
    // #6264 Report data-volume space on the 30 s heartbeat. A full disk broke updates, saves and auth renewal while the device still appeared online.
    const disk = readDiskSpace(home, deps.statfs ?? statfsSync)
    if (disk) info.server_disk = disk
    const rollback = text ? parseServerRollback(text, nowMs, env.GUGU_APP_VERSION ?? env.GUGU_TASK_HOST_VERSION) : null
    if (rollback) info.server_rollback = rollback
    addConnectionState()

    function addBootDiagnostics() {
      try {
        const health = JSON.parse(readText(join(home, 'data', SUPERVISOR_HEALTH_FILE)) ?? '{}') as { confirmedRestart?: unknown; at?: unknown }
        if (health.confirmedRestart === true && typeof health.at === 'number' && nowMs - health.at >= 0 && nowMs - health.at < SERVER_ACTIVITY_STALE_MS) {
          info.server_confirmed_restart = true
        }
        const activity = JSON.parse(activityText ?? '{}') as { bootFailures?: unknown }
        const failures = parseSessionBootFailures(activity.bootFailures)
        if (failures.length) info.server_boot_failures = failures
      } catch { /* Optional diagnostics do not gate device liveness. */ }
    }
  }

  function addConnectionState() {
    // Connection mode is stored by the account process. Its absence means tunnel.
    const via = readServerConnectVia(env.GUGU_TASK_HOST_USER_DATA, readText)
    if (via) info.connect_via = via.via
    if ((deps.tunnelRelayUp ?? tunnelRelayUp)()) info.tunnel_relay = 'frp'
    // #7199 Real tunnel traffic in the last ten minutes keeps the cloud computer marked in use.
    const activeAt = (deps.tunnelActiveAt ?? tunnelActiveAt)()
    if (activeAt) info.tunnel_active_at = activeAt
  }
}
