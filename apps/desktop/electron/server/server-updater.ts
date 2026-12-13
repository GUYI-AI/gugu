import { egress } from '@gugu/core/shared/egress'
import { AccountBootRejectedError, createServerVersionLifecycle, isServerPackageBad, type ServerVersionLifecycle } from './server-version-lifecycle'
// 后台校验受管安装新包，空闲或经确认才切 current。监督进程重启 server，保留安装的 tmux 会话。
import { execFileSync } from '@gugu/core/local/childProcess'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'
import { VERSION_ACTIVITY_RPC, VERSION_RESTART_RPC, VERSION_RETRY_RPC, LEGACY_VERSION_RETRY_RPC } from '@gugu/core/cloud/serverMachineHealth'
import { compareServerVersions, isServerVersion } from '@gugu/core/cloud/serverDesktopVersions'
import { createServerUpdateStateWriter, readUpdateRecord, type ServerUpdateRecord, type ServerUpdateStateWriter } from './server-update-state'
export { createServerUpdateStateWriter } from './server-update-state'
import type { FailureCause, Outcome } from '@gugu/core/shared/serverVersionOutcome'
import { serverDownloadBase } from './server-download'
import { downloadServerPackage, DownloadSiteUnreachableError } from './server-package-download'
import { packageBinary, packageCommand, touchVersion, versionBinary, versionManifestUrl } from './server-account-versions'
import { legacyGuardActive } from './server-startup'
import { controllerOwnsUpdates, readInstallation } from './server-package-environment.mts'

// 10-27 云机等 Beta 数小时。与手机同为半小时巡检；先取单行清单，发现新版本才取包。
const CHECK_INTERVAL_MS = 30 * 60 * 1000
const FIRST_CHECK_DELAY_MS = 60 * 1000
const IDLE_POLL_MS = 30 * 1000

type ServerManifest = { version: string; sha256: string; url: string }

/**
 * @@@overlay-export - 供仓外的发版工具使用;本仓里搜不到引用,但不能去掉 export。
 * @public
 */
export function parseManifest(text: string): ServerManifest {
  const [version, sha256 = '', url] = text.trim().split(/\s+/)
  if (!isServerVersion(version) || !/^[0-9a-f]{64}$/.test(sha256) || !url) throw new Error(`版本清单格式不对:${text.trim()}`)
  return { version, sha256, url }
}

type Layout = { home: string; versions: string; current: string; running: string; version: string }

/** 在受管布局里运行才返回;否则(开发/手动解包)不做自动升级。 */
export function managedLayout(env: NodeJS.ProcessEnv = process.env): Layout | null {
  const home = env.GUGU_SERVER_HOME
  const appPath = env.GUGU_TASK_HOST_APP_PATH
  const version = env.GUGU_TASK_HOST_VERSION
  if (!home || !appPath || !version) return null
  const versions = path.join(home, 'versions')
  const running = path.dirname(appPath)
  let realVersions: string
  let realRunning: string
  try {
    realVersions = fs.realpathSync(versions)
    realRunning = fs.realpathSync(running)
  } catch {
    return null
  }
  if (path.dirname(realRunning) !== realVersions) return null
  return { home, versions, current: path.join(home, 'current'), running: realRunning, version }
}

export function platformKey(platform = process.platform, arch = process.arch): string {
  if (platform === 'win32' && arch === 'x64') return 'windows-x64'
  if ((platform === 'darwin' || platform === 'linux') && (arch === 'x64' || arch === 'arm64')) return `${platform}-${arch}`
  throw new Error(`Unsupported server platform: ${platform}-${arch}`)
}

function readChannel(home: string): string {
  const installation = readInstallation(home)
  if (installation) return installation.channel
  const channel = fs.readFileSync(path.join(home, 'channel'), 'utf8').trim()
  if (!/^[a-z][a-z0-9-]*$/.test(channel)) throw new Error('Server update channel is missing or invalid')
  return channel
}

async function fetchManifest(home: string): Promise<ServerManifest> {
  const base = serverDownloadBase()
  const url = `${base}/${readChannel(home)}/${platformKey()}.txt`
  const response = await egress.fetch(url, { cache: 'no-store' }).catch(() => { throw new DownloadSiteUnreachableError(`Cannot reach the server release feed: ${url}`) })
  if (!response.ok) throw new Error(`取版本清单失败(${response.status}):${url}`)
  return parseManifest(await response.text())
}

/** 下载站上还没有这一版(清单 404、通道清单还是更旧的版本):发版时 server 包可能比桌面包晚到,这不是「这一版在这台机器上失败」。 */
class VersionNotPublishedError extends Error {}

/**
 * #6264 与 install.sh --version 一致：优先取指定版清单，其次取恰好匹配的通道清单。
 * @@@overlay-export - 同 parseManifest:供仓外的发版工具使用,不能去掉 export。
 * @public
 */
// Use the actual manifest fetch to judge reachability. On 10-09, refusal took 16 ms, bad DNS 37 ms, and a blackhole took up to 21 s across both fetches.
export async function fetchVersionManifest(
  home: string,
  version: string,
  fetchImpl: (url: string) => Promise<Response> = (url) => egress.fetch(url, { cache: 'no-store' }),
): Promise<ServerManifest> {
  const base = serverDownloadBase()
  const url = versionManifestUrl(base, version, platformKey())
  const response = await fetchImpl(url).catch(() => null)
  if (response?.ok) {
    const manifest = parseManifest(await response.text())
    if (manifest.version !== version) throw new Error(`版本清单说的是 ${manifest.version},要的是 ${version}:${url}`)
    return manifest
  }
  const channel = await fetchImpl(`${base}/${readChannel(home)}/${platformKey()}.txt`).catch(() => null)
  const latest = channel?.ok ? parseManifest(await channel.text()) : null
  if (latest?.version === version) return latest
  const message = `下载站上没有 ${version} 版本(${response ? response.status : '无法连接'}):${url}`
  if (!response && !channel) throw new DownloadSiteUnreachableError(message)
  // 还没发 = 版本清单 404、通道还没走到这一版;通道已越过它或也取不到 = 真没有(下载站对任何不存在的路径都回 404)。
  throw response?.status === 404 && latest && compareServerVersions(latest.version, version) < 0
    ? new VersionNotPublishedError(message)
    : new Error(message)
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(fs.createReadStream(file), hash)
  return hash.digest('hex')
}

async function stageVersion({ versions }: Pick<Layout, 'versions'>, manifest: ServerManifest): Promise<void> {
  const target = path.join(versions, manifest.version)
  if (fs.existsSync(packageBinary(target))) return
  const tmp = fs.mkdtempSync(path.join(versions, '.download-'))
  try {
    const archive = path.join(tmp, 'pkg.tar.gz')
    await downloadServerPackage(manifest.url, archive)
    const actual = await sha256File(archive)
    if (actual !== manifest.sha256) throw new Error(`包校验不通过:期望 ${manifest.sha256},实际 ${actual}`)
    const extracted = path.join(tmp, 'x')
    fs.mkdirSync(extracted)
    execFileSync(process.platform === 'win32' ? path.join(process.env.SystemRoot!, 'System32', 'tar.exe') : 'tar', ['-xzf', archive, '-C', extracted])
    const [inner = ''] = fs.readdirSync(extracted)
    const innerDir = path.join(extracted, inner)
    const innerBin = packageBinary(innerDir)
    if (!inner || !fs.existsSync(innerBin)) throw new Error('新包里没有 bin/gugu-server')
    // selftest 在切换前实际加载原生模块和 tmux；切换后由 server-boot 监控连续失败。
    // #6264 help once returned before loading native modules. The selftest must run them before selecting a version that might fail on this host.
    const probe = packageCommand(innerBin, ['selftest'], { ...process.env, GUGU_SERVER_WAIT_PID: '' })
    if (process.platform === 'win32' && probe.env.GUGU_TASK_HOST_VERSION !== manifest.version) throw new Error('Windows package version mismatch')
    execFileSync(probe.executable, probe.args, { stdio: 'ignore', timeout: 60_000, env: probe.env })
    if (process.platform === 'win32') fs.writeFileSync(path.join(innerDir, '.package-sha256'), actual)
    fs.renameSync(innerDir, target)
    touchVersion(versions, manifest.version)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

type ServerUpdaterRuntime = {
  isBusy: () => boolean
  versionSwitchActivity?: () => { busy: boolean; busyAgents: number } | undefined
  beforeSwitch?: () => (() => void) | void
  /** Writes one heartbeat now, so other devices read the switch (and a confirmed restart's `waiting`) before this process exits. */
  announce?: () => Promise<void>
  shutdown: () => void
}
type ServerUpdaterDeps = ServerUpdaterRuntime & {
  log: { info: (message: string, fields?: Record<string, unknown>) => void; warn: (message: string, fields?: Record<string, unknown>) => void }
  lifecycle?: ServerVersionLifecycle | null
  stateWriter?: ServerUpdateStateWriter
}
type ServerUpdater = {
  dispose: () => void
  bindRuntime: (runtime: ServerUpdaterRuntime) => void
  retryWhenIdle: () => boolean
  restartConfirmed: (target: unknown, confirmed: unknown) => number | false
  readBusyAgents: () => number | undefined
}
let activeUpdater: ServerUpdater | null = null
/** The one run process owns this instance; both cloud and SSH handlers call it. */
export const singleServerUpdater = (): ServerUpdater | null => activeUpdater
/** Local attach calls and authenticated device RPCs share the same updater actions. */
export function callServerUpdate(type: string, payload: unknown) {
  if (type === VERSION_ACTIVITY_RPC) {
    const busyAgents = activeUpdater?.readBusyAgents()
    return typeof busyAgents === 'number' && Number.isSafeInteger(busyAgents) && busyAgents >= 0
      ? { result: { busyAgents } }
      : { error: { code: 'unavailable', message: 'Current server activity is unavailable' } }
  }
  if (type === VERSION_RETRY_RPC || type === LEGACY_VERSION_RETRY_RPC) {
    return activeUpdater?.retryWhenIdle() ? { result: { requested: true } }
      : { error: { code: 'unavailable', message: 'Server updates are not managed by this process' } }
  }
  if (type === VERSION_RESTART_RPC) {
    const value = payload as { version?: unknown; confirmed?: unknown } | null
    const at = activeUpdater?.restartConfirmed(value?.version, value?.confirmed)
    return typeof at === 'number' ? { result: { requested: true, at } }
      : { error: { code: 'invalid_payload', message: 'Confirm the current ready target version before restarting' } }
  }
  return { error: { code: 'unknown_method', message: 'Unsupported server update action' } }
}
export function serverUpdateRpcHandlers(): DeviceRpcHandlers {
  return Object.fromEntries([VERSION_RETRY_RPC, LEGACY_VERSION_RETRY_RPC, VERSION_RESTART_RPC, VERSION_ACTIVITY_RPC]
    .map(type => [type, (payload: unknown) => callServerUpdate(type, payload)]))
}
const FAILURE_COOLDOWN_MS = 6 * 60 * 60 * 1000

type UpdateRequest = { at: number; confirmed: boolean; target?: string }

export function startServerUpdater(deps: ServerUpdaterDeps): ServerUpdater {
  const layout = managedLayout()
  let runtime: ServerUpdaterRuntime = deps
  let stopped = false
  let ticking = false
  let request: UpdateRequest | null = null
  let nextRequest = 0
  let retry: ReturnType<typeof setTimeout> | null = null
  let first: ReturnType<typeof setTimeout> | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  const controller = layout ? controllerOwnsUpdates(layout.home) : false
  const lifecycle = layout ? deps.lifecycle ?? createServerVersionLifecycle({ layout }) : null
  const state = layout ? deps.stateWriter ?? createServerUpdateStateWriter(layout.home) : null
  let record = layout ? readUpdateRecord(layout.home) : null

  const isStopped = () => stopped
  const isCurrent = (received: UpdateRequest | null) => !stopped && request === received
  const requestTimestamp = () => nextRequest = Math.max(Date.now(), nextRequest + 1)

  function publish(value: Omit<ServerUpdateRecord, 'at'>): void {
    const current = layout ? readUpdateRecord(layout.home) ?? record : record
    const next = { ...value, at: Date.now() }
    if (!next.lastOutcome && current?.lastOutcome) next.lastOutcome = current.lastOutcome
    state?.set(next.state, next.version, next.cause === 'unreachable' ? 'unreachable' : undefined, next)
    record = next
  }

  function schedule(delay: number): void {
    if (stopped) return
    if (retry !== null) clearTimeout(retry)
    retry = setTimeout(() => { retry = null; void tick(true) }, delay)
    retry.unref()
  }

  const control: ServerUpdater = {
    bindRuntime: value => { runtime = value },
    readBusyAgents: () => runtime.versionSwitchActivity?.()?.busyAgents,
    retryWhenIdle() {
      if (!layout || stopped || controller) return false
      request = { at: requestTimestamp(), confirmed: false }
      schedule(0)
      return true
    },
    restartConfirmed(target, confirmed) {
      if (!layout || stopped || confirmed !== true || !isServerVersion(target) || isServerPackageBad(layout.home, target)) return false
      // The platform controller may have prepared the package in another process.
      record = readUpdateRecord(layout.home) ?? record
      if (!record || record.version !== target || (record.state !== 'ready' && !(record.state === 'failed' && record.cause === 'boot'))) return false
      const at = requestTimestamp()
      try {
        publish({ ...record, lastOutcome: { kind: 'waiting', target, at, request: at } })
      } catch (error) {
        deps.log.warn('Could not persist the confirmed server update', { error: String(error) })
        return false
      }
      request = { at, confirmed: true, target }
      schedule(0) // Let the RPC send its acknowledgement before exit 75.
      return at
    },
    dispose() {
      stopped = true
      if (first !== null) clearTimeout(first)
      if (timer !== null) clearInterval(timer)
      if (retry !== null) clearTimeout(retry)
      lifecycle?.hold('server-update', null)
      if (activeUpdater === control) activeUpdater = null
    },
  }
  if (!layout || !lifecycle) {
    deps.log.info('Not a managed installation; automatic server updates are disabled')
    return control
  }

  const hasPreparedBinary = (target: string) => fs.existsSync(versionBinary(layout.versions, target))
  const skipTarget = (target: string, received: UpdateRequest | null): boolean => {
    let lastOutcome: Outcome | undefined
    if (isServerPackageBad(layout.home, target)) {
      if (received?.confirmed) lastOutcome = { kind: 'refused', target, cause: 'boot', at: Date.now(), request: received.at }
    } else {
      // Cool only the failed target. A newer release is still eligible.
      if (!received && record?.state === 'failed' && record.version === target && typeof record.until === 'number' && record.until > Date.now()) return true
      const currentOrOlder = target === layout.version || (!received?.confirmed && compareServerVersions(target, layout.version) <= 0)
      if (!currentOrOlder) return false
      if (received) lastOutcome = { kind: 'switched', target: layout.version, at: Date.now(), request: received.at }
    }
    publish({ state: 'idle', version: layout.version, ...(lastOutcome ? { lastOutcome } : {}) })
    if (request === received) request = null
    return true
  }

  const failUpdate = (error: unknown, target: string, received: UpdateRequest | null, resolved: boolean): void => {
    if (!isCurrent(received)) return
    if (!resolved && record?.state === 'ready') {
      deps.log.warn('Could not refresh the release feed; continuing to wait', { error: String(error) })
      return schedule(IDLE_POLL_MS)
    }
    const cause: FailureCause = error instanceof AccountBootRejectedError ? 'boot' : error instanceof DownloadSiteUnreachableError ? 'unreachable' : 'install'
    const attempts = record?.state === 'failed' && record.version === target ? (record.attempts ?? 0) + 1 : 1
    const until = Date.now() + (error instanceof VersionNotPublishedError
      ? Math.min(5 * 60 * 1000 * 2 ** (attempts - 1), FAILURE_COOLDOWN_MS) : FAILURE_COOLDOWN_MS)
    try {
      publish({ state: 'failed', version: target, cause, until, attempts,
        lastOutcome: { kind: 'failed', target, cause, at: Date.now(), ...(received ? { request: received.at } : {}) } })
    } catch (writeError) {
      deps.log.warn('Could not persist server update failure', { error: String(writeError) })
    }
    if (request === received) request = null
    lifecycle.hold('server-update', null)
    deps.log.warn('Server update failed; waiting for retry or the next check', { target, error: error instanceof Error ? error.message : String(error), until })
  }

  const shouldReadManifest = (received: UpdateRequest | null, idlePoll: boolean): boolean => {
    if (legacyGuardActive(layout.home)) {
      schedule(IDLE_POLL_MS)
      return false
    }
    if (controller && !received?.confirmed) return false
    if (!idlePoll || received?.confirmed || record?.state !== 'ready' || !runtime.isBusy()) return true
    publish({ state: 'ready', version: record.version })
    schedule(IDLE_POLL_MS)
    return false
  }

  const activatePackage = (target: string, received: UpdateRequest | null): void => {
    const resumeActivity = runtime.beforeSwitch?.()
    try {
      lifecycle.switchSupervisor({ from: layout.version, to: target, fromDir: layout.running,
        toDir: path.join(layout.versions, target), switchedAt: Date.now(), ...(received ? { request: received.at } : {}) }, () => {})
    } catch (error) {
      resumeActivity?.()
      throw error
    }
    deps.log.info('Switching server package', { from: layout.version, to: target, request: received?.at })
    control.dispose()
    runtime.shutdown()
  }

  const finishTick = (received: UpdateRequest | null) => {
    ticking = false
    if (!stopped && request && request !== received) schedule(0)
  }

  const tick = async (idlePoll = false): Promise<void> => {
    if (isStopped() || ticking) return
    ticking = true
    record = readUpdateRecord(layout.home) ?? record
    const received = request
    let target = received?.target ?? record?.version ?? layout.version
    let resolved = false
    try {
      if (!shouldReadManifest(received, idlePoll)) return
      const manifest = received?.confirmed
        ? controller || hasPreparedBinary(target)
          ? { version: target, sha256: '', url: '' }
          : await fetchVersionManifest(layout.home, target)
        : await fetchManifest(layout.home)
      resolved = true
      target = manifest.version
      if (!isCurrent(received) || skipTarget(target, received)) return

      lifecycle.hold('server-update', target)
      if (!lifecycle.ready(target)) deps.log.info('Preparing server update', { from: layout.version, to: target })
      publish({ state: 'downloading', version: target })
      lifecycle.reclaim()
      await lifecycle.stage(target, () => {
        if (!controller) return stageVersion(layout, manifest)
        if (!hasPreparedBinary(target)) throw new Error('The controller has not prepared this package')
        return Promise.resolve()
      })
      if (!isCurrent(received)) return
      publish({ state: 'ready', version: target })
      if (!received?.confirmed && runtime.isBusy()) return schedule(IDLE_POLL_MS)
      publish({ state: 'switching', version: target })
      await runtime.announce?.()
      if (isStopped()) return // Disposal can race the announcement.

      activatePackage(target, received)
    } catch (error) {
      failUpdate(error, target, received, resolved)
    } finally {
      finishTick(received)
    }
  }

  activeUpdater = control
  if (controller) deps.log.info('The platform controller selects server packages')
  else {
    first = setTimeout(() => void tick(), FIRST_CHECK_DELAY_MS)
    first.unref()
    timer = setInterval(() => void tick(), CHECK_INTERVAL_MS)
    timer.unref()
  }
  return control
}
