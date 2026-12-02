import { egress } from '@gugu/core/shared/egress'
import { AccountBootRejectedError, createServerVersionLifecycle, isServerPackageBad, type ServerVersionLifecycle } from './server-version-lifecycle'
/**
 * 咕咕 server 自己升级(product spec 第 5 条):后台悄悄下好、校验、解开,
 * **这台机器上没有 agent 在跑的时候**才切过去;切的时候终端会话(tmux)不受影响。
 *
 * 只管「经 install.sh 装的」那种布局:`<数据目录>/versions/<版本>` + `current` 软链。别的方式起的(开发、手动解包)不动。
 * 清单与 install.sh 读的是同一份:`<下载根>/<通道>/<os>-<arch>.txt`,一行「版本 sha256 地址」。
 *
 * 切换方式:改 current → 退出。有系统服务(systemd/launchd)时由它按 current 拉起新版本;
 * 兜底模式(没有服务管)就自己先起一个新版本的进程,让它等旧进程退干净再启动。
 */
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
import { touchVersion, versionManifestUrl } from './server-account-versions'
import { legacyGuardActive } from './server-startup'
import { controllerOwnsUpdates, readInstallation } from './server-package-environment.mts'

/**
 * 新版本最迟半小时就发现(原先 6 小时:新 Beta 要好几个小时才到云机器上,10-27 owner 撞到)。
 * 每次只取一行的通道清单,一台机器一天 48 次;大包只在真有新版本时下一次,下载站压力不在这。
 * 与手机端查新版同一个间隔(capacitorAppUpdate.ts)。
 */
const CHECK_INTERVAL_MS = 30 * 60 * 1000
const FIRST_CHECK_DELAY_MS = 60 * 1000
const IDLE_POLL_MS = 30 * 1000

type ServerManifest = { version: string; sha256: string; url: string }

/**
 * @@@overlay-export - 供仓外的发版工具使用;本仓里搜不到引用,但不能去掉 export。
 * @public
 */
export function parseManifest(text: string): ServerManifest {
  const [version, sha256, url] = text.trim().split(/\s+/)
  if (!isServerVersion(version) || !/^[0-9a-f]{64}$/.test(sha256 ?? '') || !url) throw new Error(`版本清单格式不对:${text.trim()}`)
  return { version, sha256, url }
}

type Layout = { home: string; versions: string; current: string; running: string; version: string }

/**
 * #6264 把「升级走到哪了」写给这台机器上各账号的进程看:它们随心跳报上去,「设置 → 设备」那一行据此显示
 * 「更新中」/「有新版本,空闲时自动更新」。读侧(packages/core/src/cloud/deviceHostInfo.ts)按时间判过期:
 * 守护进程半路没了,这个文件不会让界面永远挂着「更新中」。
 */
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

function platformKey(): string {
  const os = process.platform === 'darwin' ? 'darwin' : 'linux'
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  return `${os}-${arch}`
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
 * 两份清单都没拿到任何应答(被拒、解析不了、连接超时):这台机器连不上下载站。由这一次真下载来判,❌ 另做联网检测。
 * 实测(mac1,10-09):被拒 16 ms、解析不了 37 ms;黑洞每次 fetch 卡满 undici 的 10 s 连接超时,两份清单最坏 21 s。
 */

/**
 * #6264 某一个版本的清单(给账号换到和桌面匹配的那一版用):`<根>/<版本>/<os>-<arch>.txt`。
 * 发版脚本从带上它那一版起才写;更早的版本没有,这时通道清单正好是这一版也认(与 install.sh --version 同一条)。
 * @@@overlay-export - 同 parseManifest:供仓外的发版工具使用,不能去掉 export。
 * @public
 */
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

/**
 * 下载、校验、解开、试跑,放到 versions/<版本>。已经在那儿就直接返回。
 * `local` = 桌面经 SSH 放进来的包(这台机器上不了网):用它而 ❌ 下载,其余一步不少。
 */
async function stageVersion(layout: Pick<Layout, 'versions'>, manifest: ServerManifest, local?: string): Promise<string> {
  const target = path.join(layout.versions, manifest.version)
  const bin = path.join(target, 'bin', 'gugu-server')
  if (fs.existsSync(bin)) return target
  const tmp = fs.mkdtempSync(path.join(layout.versions, '.download-'))
  try {
    const archive = local ?? path.join(tmp, 'pkg.tar.gz')
    if (!local) {
      await downloadServerPackage(manifest.url, archive)
    }
    const actual = await sha256File(archive)
    if (actual !== manifest.sha256) throw new Error(`包校验不通过:期望 ${manifest.sha256},实际 ${actual}`)
    const extracted = path.join(tmp, 'x')
    fs.mkdirSync(extracted)
    execFileSync('tar', ['-xzf', archive, '-C', extracted])
    const [inner] = fs.readdirSync(extracted)
    const innerDir = path.join(extracted, inner ?? '')
    const innerBin = path.join(innerDir, 'bin', 'gugu-server')
    if (!inner || !fs.existsSync(innerBin)) throw new Error('新包里没有 bin/gugu-server')
    // 试跑一下再切:包在这台机器上起不来(系统太旧、架构不符、原生模块 ABI 不对),就留在旧版本上,❌ 切过去把自己弄死。
    // #6264 以前只跑 `help` —— 它在加载任何原生模块之前就退出了,等于没试。现在跑 `selftest`:真的加载
    // better-sqlite3 / node-pty / @parcel/watcher 并跑一下自带的 tmux(server-selftest.ts)。
    // 切过去之后能不能真的站稳,由预加载按连续启动失败计数(server-boot.cjs)。
    execFileSync(innerBin, ['selftest'], { stdio: 'ignore', timeout: 60_000, env: { ...process.env, GUGU_SERVER_WAIT_PID: '' } })
    fs.renameSync(innerDir, target)
    touchVersion(layout.versions, manifest.version)
    return target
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

class ServerUpdateLoop {
  private readonly layout: Layout | null
  private readonly controller: boolean
  private readonly lifecycle: ServerVersionLifecycle | null
  private readonly state: ServerUpdateStateWriter | null
  private record: ServerUpdateRecord | null
  private runtime: ServerUpdaterRuntime
  private stopped = false
  private ticking = false
  private request: UpdateRequest | null = null
  private nextRequest = 0
  private retry: ReturnType<typeof setTimeout> | null = null
  private first: ReturnType<typeof setTimeout> | null = null
  private timer: ReturnType<typeof setInterval> | null = null

  private readonly control: ServerUpdater = {
    bindRuntime: value => { this.runtime = value },
    readBusyAgents: () => this.runtime.versionSwitchActivity?.()?.busyAgents,
    retryWhenIdle: () => this.retryWhenIdle(),
    restartConfirmed: (target, confirmed) => this.restartConfirmed(target, confirmed),
    dispose: () => this.dispose(),
  }

  constructor(private readonly deps: ServerUpdaterDeps) {
    const layout = managedLayout()
    this.layout = layout
    this.runtime = deps
    this.controller = layout ? controllerOwnsUpdates(layout.home) : false
    this.lifecycle = layout ? deps.lifecycle ?? createServerVersionLifecycle({ layout }) : null
    this.state = layout ? deps.stateWriter ?? createServerUpdateStateWriter(layout.home) : null
    this.record = layout ? readUpdateRecord(layout.home) : null
  }

  start(): ServerUpdater {
    if (!this.layout || !this.lifecycle) {
      this.deps.log.info('Not a managed installation; automatic server updates are disabled')
      return this.control
    }
    activeUpdater = this.control
    if (this.controller) this.deps.log.info('The platform controller selects server packages')
    else {
      this.first = setTimeout(() => void this.tick(), FIRST_CHECK_DELAY_MS)
      this.first.unref()
      this.timer = setInterval(() => void this.tick(), CHECK_INTERVAL_MS)
      this.timer.unref()
    }
    return this.control
  }

  private publish(value: Omit<ServerUpdateRecord, 'at'>): void {
    const { layout, record } = this
    const current = layout ? readUpdateRecord(layout.home) ?? record : record
    const next = {
      ...value,
      at: Date.now(),
      ...(value.lastOutcome ? {} : current?.lastOutcome ? { lastOutcome: current.lastOutcome } : {}),
    }
    this.state?.set(next.state, next.version, next.cause === 'unreachable' ? 'unreachable' : undefined, next)
    this.record = next
  }

  private schedule(delay: number): void {
    if (this.stopped) return
    if (this.retry !== null) clearTimeout(this.retry)
    this.retry = setTimeout(() => {
      this.retry = null
      void this.tick(true)
    }, delay)
    this.retry.unref()
  }

  private retryWhenIdle(): boolean {
    if (!this.layout || this.stopped || this.controller) return false
    this.request = { at: this.nextRequest = Math.max(Date.now(), this.nextRequest + 1), confirmed: false }
    this.schedule(0)
    return true
  }

  private restartConfirmed(target: unknown, confirmed: unknown): number | false {
    const { layout } = this
    if (!layout || this.stopped || confirmed !== true || !isServerVersion(target) || isServerPackageBad(layout.home, target)) return false
    // A platform controller can prepare the same state file from another process.
    this.record = readUpdateRecord(layout.home) ?? this.record
    const { record } = this
    if (
      !record || record.version !== target ||
      (record.state !== 'ready' && !(record.state === 'failed' && record.cause === 'boot'))
    ) return false
    const at = this.nextRequest = Math.max(Date.now(), this.nextRequest + 1)
    try {
      this.publish({ ...record, lastOutcome: { kind: 'waiting', target, at, request: at } })
    } catch (error) {
      this.deps.log.warn('Could not persist the confirmed server update', { error: String(error) })
      return false
    }
    this.request = { at, confirmed: true, target }
    // Leave the RPC response a turn to publish its acknowledgement before exit 75.
    this.schedule(0)
    return at
  }

  private dispose(): void {
    this.stopped = true
    if (this.first !== null) clearTimeout(this.first)
    if (this.timer !== null) clearInterval(this.timer)
    if (this.retry !== null) clearTimeout(this.retry)
    this.lifecycle?.hold('server-update', null)
    if (activeUpdater === this.control) activeUpdater = null
  }

  private async tick(idlePoll = false): Promise<void> {
    if (this.stopped || this.ticking) return
    this.ticking = true
    const layout = this.layout!
    this.record = readUpdateRecord(layout.home) ?? this.record
    const received = this.request
    let target = this.requestedTarget(layout, received)
    let resolved = false
    try {
      if (!this.shouldReadManifest(layout, received, idlePoll)) return
      const manifest = received?.confirmed
        ? this.controller || this.hasPreparedBinary(layout, target)
          ? { version: target, sha256: '', url: '' }
          : await fetchVersionManifest(layout.home, target)
        : await fetchManifest(layout.home)
      resolved = true
      target = manifest.version
      if (!this.isCurrent(received)) return
      if (this.skipTarget(layout, target, received)) return
      await this.preparePackage(layout, manifest)
      if (!this.isCurrent(received)) return
      this.publish({ state: 'ready', version: target })
      if (!received?.confirmed && this.runtime.isBusy()) return this.schedule(IDLE_POLL_MS)
      // The lifecycle verifies the environment and boot before recording pending/current.
      this.publish({ state: 'switching', version: target })
      await this.runtime.announce?.()
      if (this.stopped) return
      this.activatePackage(layout, target, received)
    } catch (error) {
      this.failUpdate(error, target, received, resolved)
    } finally {
      this.finishTick(received)
    }
  }

  private requestedTarget(layout: Layout, received: UpdateRequest | null): string {
    return received?.target ?? this.record?.version ?? layout.version
  }

  private shouldReadManifest(layout: Layout, received: UpdateRequest | null, idlePoll: boolean): boolean {
    if (legacyGuardActive(layout.home)) {
      this.schedule(IDLE_POLL_MS)
      return false
    }
    if (this.controller && !received?.confirmed) return false
    if (idlePoll && !received?.confirmed && this.record?.state === 'ready' && this.runtime.isBusy()) {
      this.publish({ state: 'ready', version: this.record.version })
      this.schedule(IDLE_POLL_MS)
      return false
    }
    return true
  }

  private isCurrent(received: UpdateRequest | null): boolean {
    return !this.stopped && this.request === received
  }

  private hasPreparedBinary(layout: Layout, target: string): boolean {
    return fs.existsSync(path.join(layout.versions, target, 'bin/gugu-server'))
  }

  private skipTarget(layout: Layout, target: string, received: UpdateRequest | null): boolean {
    if (isServerPackageBad(layout.home, target)) {
      this.publish({ state: 'idle', version: layout.version,
        ...(received?.confirmed ? { lastOutcome: { kind: 'refused', target, cause: 'boot', at: Date.now(), request: received.at } as Outcome } : {}) })
      if (this.request === received) this.request = null
      return true
    }
    // A failure cools down its target, not subsequently published releases.
    const { record } = this
    if (!received && record?.state === 'failed' && record.version === target && typeof record.until === 'number' && record.until > Date.now()) return true
    if (target === layout.version || (!received?.confirmed && compareServerVersions(target, layout.version) <= 0)) {
      this.publish({ state: 'idle', version: layout.version,
        ...(received ? { lastOutcome: { kind: 'switched', target: layout.version, at: Date.now(), request: received.at } as Outcome } : {}) })
      if (this.request === received) this.request = null
      return true
    }
    return false
  }

  private preparePackage(layout: Layout, manifest: ServerManifest) {
    const { version: target } = manifest
    const lifecycle = this.lifecycle!
    lifecycle.hold('server-update', target)
    if (!lifecycle.ready(target)) this.deps.log.info('Preparing server update', { from: layout.version, to: target })
    this.publish({ state: 'downloading', version: target })
    lifecycle.reclaim()
    return lifecycle.stage(target, () => {
      if (this.controller) {
        if (!this.hasPreparedBinary(layout, target)) throw new Error('The controller has not prepared this package')
        return Promise.resolve()
      }
      return stageVersion(layout, manifest)
    })
  }

  private activatePackage(layout: Layout, target: string, received: UpdateRequest | null): void {
    const resumeActivity = this.runtime.beforeSwitch?.()
    try {
      this.lifecycle!.switchSupervisor({ from: layout.version, to: target, fromDir: layout.running,
        toDir: path.join(layout.versions, target), switchedAt: Date.now(), ...(received ? { request: received.at } : {}) }, () => {})
    } catch (error) {
      resumeActivity?.()
      throw error
    }
    this.deps.log.info('Switching server package', { from: layout.version, to: target, request: received?.at })
    this.control.dispose()
    this.runtime.shutdown()
  }

  private failUpdate(error: unknown, target: string, received: UpdateRequest | null, resolved: boolean): void {
    if (!this.isCurrent(received)) return
    const { record } = this
    if (!resolved && record?.state === 'ready') {
      this.deps.log.warn('Could not refresh the release feed; continuing to wait', { error: String(error) })
      return this.schedule(IDLE_POLL_MS)
    }
    const cause: FailureCause = error instanceof AccountBootRejectedError ? 'boot' : error instanceof DownloadSiteUnreachableError ? 'unreachable' : 'install'
    const attempts = record?.state === 'failed' && record.version === target ? (record.attempts ?? 0) + 1 : 1
    const until = Date.now() + (error instanceof VersionNotPublishedError
      ? Math.min(5 * 60 * 1000 * 2 ** (attempts - 1), FAILURE_COOLDOWN_MS) : FAILURE_COOLDOWN_MS)
    try {
      this.publish({ state: 'failed', version: target, cause, until, attempts,
        lastOutcome: { kind: 'failed', target, cause, at: Date.now(), ...(received ? { request: received.at } : {}) } })
    } catch (writeError) {
      this.deps.log.warn('Could not persist server update failure', { error: String(writeError) })
    }
    if (this.request === received) this.request = null
    this.lifecycle!.hold('server-update', null)
    this.deps.log.warn('Server update failed; waiting for retry or the next check', { target, error: error instanceof Error ? error.message : String(error), until })
  }

  private finishTick(received: UpdateRequest | null): void {
    this.ticking = false
    if (!this.stopped && this.request && this.request !== received) this.schedule(0)
  }
}

export function startServerUpdater(deps: ServerUpdaterDeps): ServerUpdater {
  return new ServerUpdateLoop(deps).start()
}
