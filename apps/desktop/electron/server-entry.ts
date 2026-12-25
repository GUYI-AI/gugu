// Server and desktop share main. Dynamically load it after the Electron shim and account paths
// are installed; a static import runs before the CommonJS loader hook.
import { REMOTE_TUNNEL_OPEN } from '@gugu/core/cloud/remoteTunnel'
import fs from 'node:fs'
import Module from 'node:module'
import readline from 'node:readline'
import path from 'node:path'
import { packageBinary } from './server/server-account-versions'
import { isProcessAlive } from './server/process-alive'
import { accountLockDataDirs, accountLockHolder } from './server/server-account-lock'
import { ensureCaBundleForChildren } from './server/server-ca-bundle'
import {
  applyAccountEnv,
  readServerAccount,
  readSignedOutMark,
  removeStoredSession,
  supervisorDataDir,
  writeSignedOutMark,
} from './server/server-layout'
import * as serverShim from './server/server-electron-shim'
import { REMOTE_PROTOCOL_VERSION } from '@gugu/core/cloud/serverMachineHealth'
import { ensurePrivateDir, requirePrivateDir, summarizeChanges, tightenServerTree } from './server/server-permissions'
import { assertRuntimeBackend, ownPackageIdentity, packageBackend, packageIdentity, prepareInstallation } from './server/server-package-environment.mts'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { resolveServerHome } from './server/server-installation'
import { SERVER_LOGIN_FOR_UNINSTALL, SERVER_LOGIN_REVOKED, UNINSTALL_ARCHIVE_PENDING, UNINSTALL_ARCHIVE_RECEIPT } from './server/server-names'
import { homeLockHolder, inspectAccountLayout } from './server/server-startup'
import { installNodeEgress } from './egress/install-node'
import { egressErrorText } from './foundation/egress/error-text'
import { configureNodeNetwork } from '@gugu/core/local/node-network.mjs'
import { stopAccountProcess } from './account-stop'
import { grantIfSignedOut, followDesktopControl, takingAppearance, parseDesktopAccountInput, reportDeviceToWindow, reportServingToWindow, reportUnreadToWindow, changeSignInUnderLock, signOutAlone, withServerSignInLock } from './server/desktop-account-control'
import { accountAuth, accountServing, accountWindowCalls, type VoiceCallAnnouncement, onAccountDevice, onAccountUnread, reportAccountDevice } from './account-ready'
import { launcherFact } from '../shared/launcher-facts'
import type { ConfirmedSleep } from './session/main/core/activity/confirmed-sleep'
import { takeWindowAppearance } from './foundation/window-appearance'
import { HostLocaleStore, environmentLanguages, installHostLocaleStore } from './foundation/host-locale-store'

configureNodeNetwork()
// Login/unregister CLI commands do not load main.ts. Install before dispatching any of them.
installHostLocaleStore(new HostLocaleStore(environmentLanguages))
installNodeEgress({ explain: egressErrorText })

const stderr = (line: string): void => void process.stderr.write(`${line}\n`)

type ModuleLoader = (request: string, ...rest: unknown[]) => unknown
const moduleInternals = Module as unknown as { _load: ModuleLoader }
const originalLoad = moduleInternals._load
const warnedMembers = new Set<PropertyKey>()
const shimWithLoudMisses = new Proxy(serverShim.default as Record<PropertyKey, unknown>, {
  get(target, key) {
    if (key in target || key === '__esModule' || key === 'default' || typeof key !== 'string') {
      return Reflect.get(target, key)
    }
    if (!warnedMembers.has(key)) {
      warnedMembers.add(key)
      stderr(`[server] electron.${key} 未在 server-electron-shim.ts 覆盖 —— 某个模块在用它,补上替身`)
    }
    return undefined
  },
})
moduleInternals._load = function patchedLoad(this: unknown, request: string, ...rest: unknown[]) {
  if (request === 'electron') return shimWithLoudMisses
  return originalLoad.call(this, request, ...rest)
}

process.env.GUGU_SERVER_MODE = '1'
// #6264 Direct SSH needs the same tier-derived device id as the later account process, even when login does not load main.
// Even login without main needs the correct device tier. Preserve explicit developer overrides.
declare const __GUGU_TIER__: string
if (!process.env.GUGU_TIER) process.env.GUGU_TIER = __GUGU_TIER__
const serverHome = resolveServerHome()
process.env.GUGU_SERVER_HOME = serverHome
// Protect server data without changing the umask inherited by agents working in user projects.
try {
  ensurePrivateDir(serverHome)
} catch (error) {
  stderr(`[server] 数据目录 ${serverHome} 不能用:${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
// The first shim lookup caches userData, so each command selects its own directory before it runs.

// Leave this unset here: the supervisor, signed-in account and login commands use different data directories. The shim's first lookup would permanently pin the wrong one.
const USAGE = `用法:
  gugu-server                    运行咕咕 server(常驻;一般由系统服务拉起)
  gugu-server login              ${REMOTE_TUNNEL_OPEN ? '在这台服务器上登录一个咕咕账号(链接 + 短码,不需要浏览器)' : '远程隧道暂未开放:在咕咕桌面用远程 SSH 添加这台机器'}
                                 一个系统用户只能登录一个咕咕账号;另一个账号请使用另一个系统用户
  gugu-server login --grant-stdin 用咕咕桌面经 SSH 递来的一次性凭证登录(桌面自动调用,不用手敲)
  gugu-server login --name 名字   设置这台机器在设备列表里的名称
  gugu-server logout [邮箱]      退出登录(登录了好几个人时写上是谁)
  gugu-server status [--json]    看看版本、登录了谁、在不在跑、数据放在哪;登录失效 / 被移除的账号也列出来
  gugu-server --version          只打出这份咕咕 server 的版本号
  gugu-server service install    注册常驻服务:SSH 断开不停、重启自己起来(不要 root)
  gugu-server start              启动已安装的 server 或重新登录后恢复运行
  gugu-server service uninstall  移除常驻服务
  gugu-server stop               停掉正在运行的 server(连同各账号的进程)
  gugu-server selftest           检查这份咕咕 server 在这台机器上能不能跑(原生模块、自带的 tmux)
  gugu-server prepare-install    安装器核对包与既有安装的环境(不读取账号凭据)
  gugu-server unregister
                                 把这台机器从这个账号里移除并注销登录(卸载时自动调用)
  gugu-server revoke-login <owner> --session-id | --confirmed-session <id>
                                卸载时报告账号会话，或在桌面确认撤销后清理本地凭据
  gugu-server link [--adopt-ssh]
                                 把标准输入输出接到这个账号的咕咕 server 上(远程 SSH:桌面经 SSH 自动调用)
  gugu-server agent-home status
  gugu-server agent-home import <provider> [--groups settings,mcp,...]
  gugu-server agent-home skip <provider>
  gugu-server open-url <网址或文件>
                                 在正看着这条会话的咕咕桌面上打开网页(会话进程的 $BROWSER 就是它)
  gugu-server resume
                                 通知保留的账号进程恢复连接并立即补收消息
  gugu-server match-version (--desktop <桌面 id> --version <版本> | --apply <版本>)
                                 旧桌面兼容入口:查看 current/已准备目标，或确认重启到已准备目标`

function fail(error: unknown): never {
  stderr(`[server] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
  process.exit(1)
}

const out = (line: string): void => void process.stdout.write(`${line}\n`)

function printAndExit(line: string): never {
  out(line)
  return process.exit(0)
}

/** Account ownership failures must reach the CLI instead of becoming a stale PID. */
function lockHolder(dataDir: string): number | null {
  return dataDir === supervisorDataDir() ? homeLockHolder(serverHome) : accountLockHolder(dataDir)
}

function signalIfPresent(pid: number, signal: NodeJS.Signals): void {
  try { process.kill(pid, signal) } catch { /* The process may have exited. */ }
}

// #6264 A killed or OOMed supervisor can leave account processes alive. Let them close sessions and release their locks first.
// #6264 A surviving account has 30 seconds to exit before escalation. Recheck its lock for every signal.
async function stopAccountProcesses(): Promise<number[]> {
  const holders = accountLockDataDirs(serverHome).flatMap((dataDir) => {
    const pid = accountLockHolder(dataDir)
    return pid !== null && pid !== process.pid ? [{ pid, dataDir }] : []
  })
  const stillOwnsLock = (holder: { pid: number; dataDir: string }) => accountLockHolder(holder.dataDir) === holder.pid
  const signalHolders = (signal: NodeJS.Signals) => {
    for (const holder of holders) {
      if (stillOwnsLock(holder)) signalIfPresent(holder.pid, signal)
    }
  }
  signalHolders('SIGTERM')
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline && holders.some(stillOwnsLock)) {
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  signalHolders('SIGKILL')
  return holders.map(({ pid }) => pid)
}

async function stopServerProcess(pid: number, graceMs: number): Promise<void> {
  if (process.platform === 'win32') {
    const { markStopped } = await import('./server/server-keeper')
    markStopped(serverHome)
    if (!(await waitForPidExit(pid, graceMs))) throw new Error(`Windows server ${pid} did not acknowledge stop`)
    return
  }
  const { readRunningServer, stopSystemdService } = await import('./server/server-service')
  if (readRunningServer()?.supervisedBy === 'systemd') {
    stopSystemdService()
    if (!(await waitForPidExit(pid, graceMs))) throw new Error(`systemd 未能停止 server 进程 ${pid}`)
    return
  }
  const { signalProcessDescendantsSync } = await import('@gugu/session-core/acp/node')
  try { process.kill(pid, 'SIGTERM') }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return; throw error }
  if (await waitForPidExit(pid, graceMs)) return
  // Snapshot the owned live root before severing its detached descendants' parent chain.
  let cleanupError: unknown
  try { signalProcessDescendantsSync([pid], 'SIGKILL') }
  catch (error) { cleanupError = error }
  try { process.kill(pid, 'SIGKILL') }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
  out(`Server did not exit after TERM; used KILL for pid ${pid}.`)
  if (!(await waitForPidExit(pid, 5_000))) throw new Error(`Process ${pid} did not exit after KILL`)
  if (cleanupError) throw cleanupError
}

/** 升级换版时新进程由旧进程拉起:等旧的完全退出(单实例锁放掉)再启动,最多等 60 秒。 */
async function waitForPidExit(pid: number, timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return !isProcessAlive(pid)
}

function tightenOwnTree(): void {
  try {
    const changes = tightenServerTree(serverHome)
    if (changes.length === 0) return
    const line = `${new Date().toISOString()} INFO  收紧数据目录权限 ${JSON.stringify(summarizeChanges(changes))}`
    stderr(line)
  } catch (error) {
    stderr(`[server] 收紧数据目录权限失败:${error instanceof Error ? error.message : String(error)}`)
  }
}

function prepareRuntimeInstallation(): void {
  const identity = ownPackageIdentity()
  assertRuntimeBackend(identity, getSupabaseUrl())
  prepareInstallation(serverHome, identity, {
    updateOwner: process.env.GUGU_CLOUD_COMPUTER === '1' ? 'controller' : undefined,
  })
}

/** Both run and the deployed supervisor's boot probe enter this exact account body. */
async function runAccount(userId: string, directory: string, dataDir = path.join(directory, 'data')): Promise<void> {
  if (!fs.statSync(directory).isDirectory()) throw new Error(`Account directory is unavailable: ${directory}`)
  applyAccountEnv(userId, process.env, directory, dataDir)
  fs.rmSync(path.join(serverHome, UNINSTALL_ARCHIVE_RECEIPT), { force: true })
  fs.rmSync(path.join(serverHome, UNINSTALL_ARCHIVE_PENDING), { force: true })
  ensureCaBundleForChildren(dataDir)
  await import('./main')
}

async function prepareServerInstall(args: string[]): Promise<void> {
  const argument = (name: string): string | undefined => {
    const index = args.indexOf(name)
    return index < 0 ? undefined : args[index + 1] || undefined
  }
  const directory = argument('--candidate')
  const own = ownPackageIdentity()
  const channel = argument('--channel') ?? own.channel
  const owner = argument('--update-owner') ?? 'server'
  if (owner !== 'server' && owner !== 'controller') throw new Error('Invalid server update owner')
  let identity = own
  if (directory) {
    if (path.dirname(fs.realpathSync(directory)) !== fs.realpathSync(path.join(serverHome, 'versions'))) throw new Error('Candidate is outside the installation')
    const metadata = path.join(directory, 'app', 'dist-electron', 'server-build.json')
    identity = fs.existsSync(metadata) ? packageIdentity(JSON.parse(fs.readFileSync(metadata, 'utf8')))
      : packageIdentity({ schema: 1, backendUrl: packageBackend(directory), channel })
  }
  if (channel !== identity.channel) throw new Error('Requested update channel does not match the compiled server package')
  const migrateFrom = argument('--migrate-from')
  const installation = prepareInstallation(serverHome, identity, { updateOwner: owner, migrateFrom })
  if ((owner === 'controller' || process.platform === 'win32') && directory) {
    if (args.includes('--activate')) {
      const { activateServerPackage, ServerPackageDeferredError } = await import('./server/server-version-lifecycle')
      try {
        await activateServerPackage(serverHome, directory, { migrateFrom })
      } catch (error) {
        if (error instanceof ServerPackageDeferredError) { stderr(error.message); return process.exit(75) }
        throw error
      }
    } else {
      const { checkAccountBoot } = await import('./server/server-selftest')
      await checkAccountBoot(packageBinary(directory))
    }
  }
  return printAndExit(JSON.stringify(installation))
}

async function runServerSupervisor(): Promise<void> {
  // 旧版本按宽松 umask 建过的目录与文件:每次启动收一遍(升级换版后的第一次启动就把老机器修好)。
  const { runSingleServer } = await import('./server/server-run')
  await runSingleServer(() => {
    tightenOwnTree()
    prepareRuntimeInstallation()
  }, runAccount)
}

async function runDeployedAccount(args: string[]): Promise<void> {
  // Compatibility for already deployed supervisors: no home lock, the same main and account lock.
  const userId = args.at(0)
  if (!userId || !/^[a-zA-Z0-9_-]{1,128}$/.test(userId) || !fs.existsSync(path.join(serverHome, 'accounts', userId))) {
    stderr(`没有这个账号:${userId ?? '(未指定)'}`)
    process.exit(2)
  }
  await runAccount(userId, path.join(serverHome, 'accounts', userId))
}

/**
 * @@@desktop-account - The desktop window runs each signed-in account's sessions in a process of the server's shape:
 * this command, started by the window. Its stdin is the window's control channel and stays open:
 * - the first line is `{ account, directory, appearance }` (never argv or the environment). `directory` is the
 *   account's own directory, `<desktop userData>/accounts/<id>`: this process's data directory, the one only it writes.
 *   `appearance` is what the window is drawn in; `{ op: 'appearance', appearance }` follows on every change
 *   (foundation/window-appearance.ts).
 * - when this account has no session of its own yet (none stored in its directory), it reports `needs-grant` and the
 *   window's next line is `{ op: 'grant', grant }`, an approved sign-in request, redeemed once.
 * - the window's questions follow as `{ op, id }`, answered by id on the report channel (desktop-account-control.ts
 *   followDesktopControl): a fresh sign-in for its page of this account, a voice call
 *   of one of its sessions, the computer's sleep and wake.
 * - a sign-out is not a command: once this account's process has stopped, the window starts one with the first line
 *   `{ account, directory, signOut: true, generation }` (no key), which, holding the account's lock, removes the sign-in
 *   (as `gugu-server logout`) if the window's record of that sign-out is still there with that generation, loads
 *   nothing and exits 0 (signOutAlone). The account process takes that lock before it writes a grant.
 * - its end is the window gone: the process stops, so a crashed window leaves no account process behind.
 * The process is the desktop's own device (`runCommand` declares it `desktop`, shared/device-kind.ts).
 */
/** The desktop account process's report channel to the window (desktop-account-control.ts). */
const WINDOW_REPORT_FD = 3

/**
 * The device row this computer registered for the account before, as its home keeps it: known without the network, so the
 * window reaches this process offline too (it holds the account's sessions and view state). None at the account's first
 * start; the registration that follows reports what the cloud answers (device-heartbeat-host.ts).
 */
async function reportRegisteredDevice(account: string): Promise<void> {
  const { deviceFile, readCachedDeviceId } = await import('@gugu/core/cloud/deviceRuntime')
  if (fs.existsSync(deviceFile(process.env, account))) reportAccountDevice(await readCachedDeviceId(process.env, account))
}

async function runDesktopAccount(): Promise<void> {
  const { redeemDesktopGrant, mintPageSignIn } = await import('./server/server-login')
  const control = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]()
  const first = await control.next()
  if (first.done) throw new Error('desktop-account: the window sent nothing')
  const input = parseDesktopAccountInput(first.value)
  if (input.signOut) {
    const { AccountInstanceLock } = await import('./server/server-account-instance-lock')
    signOutAlone(input.directory, input.signOut.generation, new AccountInstanceLock())
    return process.exit(0)
  }
  takeWindowAppearance(input.appearance)
  const lines = takingAppearance(control, takeWindowAppearance)
  const report = (line: string) => fs.writeSync(WINDOW_REPORT_FD, line)
  // The window made the account's directory before it started this process (session-data-dir.ts makeAccountDirectory).
  requirePrivateDir(input.directory)
  // Held from before a grant is written here to the process's end (the server's start finds it held).
  if (!serverShim.holdAccountLock(input.directory)) throw new Error('desktop-account: the account is already running')
  const grant = await grantIfSignedOut(lines, input.directory, report)
  // No grant came (the window went away): nothing is open yet (main has not loaded).
  if (grant === null) return process.exit(0)
  void followDesktopControl(lines, stopAccountProcess, {
    'page-sign-in': () => mintPageSignIn(accountAuth, input.account),
    'voice-call': async (command) => ({ delivered: await accountWindowCalls().announceVoiceCall(command as VoiceCallAnnouncement) }),
    'device-slept': async (command) => { accountWindowCalls().deviceSlept(command as ConfirmedSleep); return {} },
    'host-resumed': async () => { accountWindowCalls().hostResumed(); return {} },
    'busy-sessions': async () => ({ sessions: await accountWindowCalls().busySessions() }),
    'stop-terminals': async () => ({ running: await accountWindowCalls().stopTerminals() }),
  }, report)
  void reportServingToWindow(accountServing(), report)
  onAccountDevice((deviceId) => reportDeviceToWindow(deviceId, report))
  onAccountUnread((count) => reportUnreadToWindow(count, report))
  applyAccountEnv(input.account, process.env, input.directory, input.directory)
  if (grant) await redeemDesktopGrant(grant, input.account, input.directory)
  await reportRegisteredDevice(input.account)
  await runAccount(input.account, input.directory, input.directory)
}

async function startServerService(): Promise<void> {
  const { restartServerAfterLogin } = await import('./server/server-service')
  restartServerAfterLogin(out)
  return process.exit(0)
}

async function logoutServerAccount(args: string[]): Promise<void> {
  const target = readServerAccount()
  const who = args[0]
  if (!target?.signedIn || (who && target.email !== who && target.userId !== who)) {
    out(target?.signedIn ? `This server is signed in as ${target.email ?? target.userId}.` : '这台机器上没有登录的账号。')
    return process.exit(1)
  }
  // 退的是此刻存着的这一次登录(它的 server 会话;续期不换,重新登录就是另一次)。
  applyAccountEnv(target.userId)
  const { storedLogin } = await import('./server/server-revoke-login')
  const decided = storedLogin(target.userId)
  // 先停 server,再删登录态:还在跑的 server 不会把续期后的登录态写回来(launchd 包装器把 143 也当正常退出,不会拉起)。
  // 只删登录态,这个账号的会话记录、任务库留着:同一个人再登录,东西都还在。
  const pid = lockHolder(target.dataDir)
  if (pid && process.platform === 'win32') await stopServerProcess(pid, 45_000)
  else if (pid) {
    try { process.kill(pid, 'SIGTERM') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
    if (!(await waitForPidExit(pid, 45_000))) throw new Error(`server 进程 ${pid} 尚未退出，退出登录未完成。`)
  }
  // 拿着 server 的登录锁(登录换目录、发布也拿它)和账号锁再看一眼:期间又登录过(另一次会话、另一个账号)就不删。
  const { AccountInstanceLock } = await import('./server/server-account-instance-lock')
  const removed = await withServerSignInLock(serverHome, new AccountInstanceLock(), () => changeSignInUnderLock(target.dataDir, new AccountInstanceLock(),
    () => readServerAccount()?.userId === target.userId && storedLogin(target.userId) === decided,
    () => { removeStoredSession(target.dataDir); writeSignedOutMark(target.dataDir, 'logout') }))
  if (!removed) {
    out('退出期间这台机器又登录过,新的登录留着,没有删除。')
    return process.exit(1)
  }
  return printAndExit(`已退出 ${target.email ?? target.userId}。server 已停止;账号数据保留。`)
}

function accountStatusOverview(
  inventory: ReturnType<typeof inspectAccountLayout>,
  migrationRequired: boolean,
  readAccountRuntime: typeof import('./server/server-account-runtime').readAccountRuntime,
) {
  const runtimes = new Map(inventory.map(account => [account.id, readAccountRuntime(path.join(account.dir, 'data'))]))
  const pidOf = (userId: string) => runtimes.get(userId)?.pid ?? null
  const accounts = inventory.map(account => ({ userId: account.id, email: account.email,
    signedIn: account.signedIn, running: account.signedIn && pidOf(account.id) !== null,
    version: account.signedIn ? runtimes.get(account.id)?.version ?? null : null,
    signedOut: account.signedIn ? null : readSignedOutMark(path.join(account.dir, 'data')) }))
    .filter(account => migrationRequired || account.signedIn || account.signedOut)
  return { accounts, pidOf }
}

async function reportServerStatus(args: string[]): Promise<void> {
  const { describeService, readRunningServer } = await import('./server/server-service')
  const running = readRunningServer()
  out(`版本:${launcherFact('GUGU_TASK_HOST_VERSION')}`)
  out(`数据目录:${serverHome}`)
  // 在跑的那个可能还是旧版本(等空闲才切):版本以它自己的为准,❌ 拿这条命令自己的版本冒充。
  out(`运行状态:${running ? `在运行(进程 ${running.pid}${running.version ? `,版本 ${running.version}` : ''})` : '没在运行'}`)
  out(`常驻服务:${describeService()}`)
  const { formatAccountLines, formatStatusJson } = await import('./server/server-status')
  const { readAccountRuntime, installedPackageVersion } = await import('./server/server-account-runtime')
  // Diagnostic only: an interrupted migration must not look like an empty installation.
  const inventory = inspectAccountLayout(serverHome)
  const migrationRequired = inventory.some(account => account.dir !== path.join(serverHome, 'account'))
  if (migrationRequired) out(`需要先执行 gugu-server start 迁移账号目录：${inventory.map(account => account.email ?? account.id).join(', ')}`)
  const { accounts, pidOf } = accountStatusOverview(inventory, migrationRequired, readAccountRuntime)
  for (const line of formatAccountLines(accounts, pidOf)) out(line)
  // 咕咕桌面经 SSH 读的那一份(机器显示离线时,问清是没开机还是登录没了)。
  if (args.includes('--json')) {
    process.stdout.write(formatStatusJson({ version: launcherFact('GUGU_TASK_HOST_VERSION'), installedVersion: installedPackageVersion(serverHome), supervisorVersion: running?.version ?? null, accounts, ...(migrationRequired ? { migrationRequired: true } : {}) }))
  }
  return process.exit(0)
}

async function runServiceCommand(args: string[]): Promise<void> {
  const { installService, uninstallService } = await import('./server/server-service')
  if (args[0] === 'install') {
    // 非 0 = 结束时在跑的不是这一版(原因与下一步已经打出来了),install.sh 据此不报成功。
    return process.exit((await installService(out)) ? 0 : 1)
  }
  if (args[0] === 'uninstall') await uninstallService(out)
  else {
    stderr(`用法:gugu-server service install | uninstall`)
    process.exit(2)
  }
  return process.exit(0)
}

async function stopServerCommand(): Promise<void> {
  // #6264 先告诉看门人「是有人要停」,再停守护进程;最后把漏网的账号进程(孤儿)一并收掉。
  const { liveKeeperPid, markStopped } = await import('./server/server-keeper')
  if (process.platform === 'win32') {
    const pid = lockHolder(supervisorDataDir())
    if (pid) await stopServerProcess(pid, 45_000)
    else markStopped(serverHome)
    return printAndExit(pid ? 'Server stopped.' : 'Server is not running.')
  }
  markStopped(serverHome)
  const keeper = liveKeeperPid(serverHome)
  if (keeper !== null) signalIfPresent(keeper, 'SIGTERM')
  const pid = lockHolder(supervisorDataDir())
  if (pid) await stopServerProcess(pid, 45_000)
  const strays = await stopAccountProcesses()
  if (!pid && strays.length === 0) return printAndExit('server 没在运行。')
  out('已停止。')
  return printAndExit('再次启动请执行 gugu-server start;移除开机自启请执行 gugu-server service uninstall。')
}

async function runRevokeLogin(args: string[]): Promise<void> {
  const account = readServerAccount()
  if (!account || account.userId !== args[0]) throw new Error('The server account changed during uninstall')
  const inspect = args[1] === '--session-id' && args.length === 2
  if (!inspect && (args[1] !== '--confirmed-session' || args.length !== 3)) throw new Error('Missing server sign-in revocation confirmation')
  applyAccountEnv(account.userId)
  const { revokeStoredServerLogin } = await import('./server/server-revoke-login')
  const session = await revokeStoredServerLogin(account.userId, path.join(serverHome, UNINSTALL_ARCHIVE_RECEIPT), inspect ? undefined : args[2])
  return printAndExit(inspect ? `${SERVER_LOGIN_FOR_UNINSTALL}=${session}` : SERVER_LOGIN_REVOKED)
}

async function unregisterServerAccount(args: string[]): Promise<void> {
  const account = readServerAccount()
  const i = args.indexOf('--account')
  const requested = i >= 0 ? args[i + 1] : undefined
  if (!account || (i >= 0 && requested !== account.userId)) {
    stderr(account ? `当前账号是 ${account.email ?? account.userId}，与请求的账号不符。` : '这台机器上尚未配置账号。')
    return process.exit(78)
  }
  const userId = account.userId
  applyAccountEnv(userId)
  const { unregisterAccountNow } = await import('./server/server-unregister-wiring')
  await unregisterAccountNow(userId, out)
  return process.exit(0)
}

async function keepServerRunning(): Promise<void> {
  if (process.platform === 'win32') return startServerService()
  // 开机自启(crontab @reboot)起的是看门人,由它拉起守护进程、之后崩了再拉起(server-keeper.ts)。
  const { liveKeeperPid, startKeeper } = await import('./server/server-keeper')
  if (liveKeeperPid(serverHome) !== null || lockHolder(supervisorDataDir())) return process.exit(0)
  fs.mkdirSync(path.join(supervisorDataDir(), 'logs'), { recursive: true })
  startKeeper({ home: serverHome, logFile: path.join(supervisorDataDir(), 'logs', 'service.log') })
  return process.exit(0)
}

async function matchServerVersion(args: string[]): Promise<void> {
  const { runMatchVersion } = await import('./server/match-version-cli')
  const { runningVersionOf } = await import('./server/server-account-runtime')
  const read = (file: string): string | null => {
    try {
      return fs.readFileSync(file, 'utf8')
    } catch {
      return null
    }
  }
  return process.exit(await runMatchVersion(args, out, stderr, {
    home: serverHome,
    runningVersion: (account) => {
      const pid = accountLockHolder(account.dataDir)
      if (pid === null) return null
      // /proc 只有 Linux 有;macOS 上读账号进程自己每 10 秒写的忙闲(带着版本与进程号)。
      const activity = (() => {
        try {
          return JSON.parse(read(path.join(account.dataDir, 'activity.json')) ?? '') as { pid?: unknown; version?: unknown }
        } catch {
          return {}
        }
      })()
      return runningVersionOf(pid, read) ?? (activity.pid === pid && typeof activity.version === 'string' ? activity.version : null)
    },
    supervisorRunning: () => lockHolder(supervisorDataDir()) !== null,

  }))
}

const printUsage = () => printAndExit(USAGE)
// This prints the invoked binary's version. Status reports the live one, which may wait for idle before changing.
const printServerVersion = () => printAndExit(launcherFact('GUGU_TASK_HOST_VERSION'))

const commands = new Map<string, (args: string[]) => void | Promise<void>>([
  ['prepare-install', prepareServerInstall],
  ['run', runServerSupervisor],
  ['run-account', runDeployedAccount],
  ['desktop-account', runDesktopAccount],
  ['start', startServerService],
  ['login', async args => process.exit(await (await import('./server/server-login')).runServerLogin(undefined, args))],
  ['logout', logoutServerAccount],
  ['status', reportServerStatus],
  ['service', runServiceCommand],
  ['stop', stopServerCommand],
  ['revoke-login', runRevokeLogin],
  ['unregister', unregisterServerAccount],
  ['link', async args => process.exit(await (await import('./server/link-cli')).runLink(args))],
  ['selftest', async () => process.exit(await (await import('./server/server-selftest')).runSelftest(out))],
  ['keep', keepServerRunning],
  ['agent-home', async args => process.exit(await (await import('./server/agent-home-cli')).runAgentHome(args))],
  ['open-url', async args => process.exit(await (await import('./server/open-url-cli')).runOpenUrl(args))],
  ['resume', async args => process.exit(await (await import('./server/resume-cli')).runResume(args))],
  ['match-version', matchServerVersion],
  ['help', printUsage],
  ['--help', printUsage],
  ['-h', printUsage],
  // SSH installation probes this desktop/server protocol. A server without this command is too old to pair.
  ['protocol', () => printAndExit(String(REMOTE_PROTOCOL_VERSION))],
  ['version', printServerVersion],
  ['--version', printServerVersion],
  ['-v', printServerVersion],
])

async function runCommand(command: string | undefined, args: string[]): Promise<void> {
  // @@@device-kind (shared/device-kind.ts): declared before any command runs, main or not (login, logout, unregister and
  // revoke-login reach the account's data directory without main). `desktop-account` is the desktop's account process;
  // every other command is this server's own.
  process.env.GUGU_DEVICE_KIND = command === 'desktop-account' ? 'desktop' : 'server'
  // As in window-entry.ts: only the window gives it, to its account's process.
  if (command !== 'desktop-account') delete process.env.GUGU_MACHINE_HOME
  if (['start', 'run-account', 'login', 'logout', 'unregister', 'revoke-login', 'resume', 'match-version'].includes(command ?? '')
    || (command === 'service' && args[0] === 'install')) {
    prepareRuntimeInstallation()
  }
  const handler = commands.get(command ?? 'run')
  if (handler) return handler(args)
  stderr(`不认识的命令:${command}\n${USAGE}`)
  return process.exit(2)
}

void runCommand(process.argv[2], process.argv.slice(3)).catch(fail)
