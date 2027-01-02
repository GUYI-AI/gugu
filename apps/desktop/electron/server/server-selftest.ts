/**
 * `gugu-server selftest`:升级换版之前,新包在**这台机器上**真能跑起来吗(#6264)。
 *
 * 以前试跑的是 `help`,它在加载任何原生模块之前就退出了 —— 原生模块 ABI 不对、glibc 太旧、缺动态库这些
 * 最常见的「换过去就起不来」一个都拦不住。这里把账号进程启动时一定会碰的原生部件逐个真加载一遍:
 *  · better-sqlite3:开一个内存库跑一句 SQL(会话库、任务库都靠它);
 *  · node-pty:加载原生绑定(编程终端靠它);
 *  · @parcel/watcher:加载原生绑定(文件监视靠它);
 *  · 自带的 tmux:跑 `-V`(终端会话跨重启靠它)。
 * 任何一项不过就非 0 退出,自动升级与安装脚本据此留在旧版本上。只做加载与最小调用,几百毫秒。
 */
import { execFileSync } from '@gugu/core/local/childProcess'
import fs from 'node:fs'
import path from 'node:path'
import { WINDOWS_ACCOUNT_BOOT_TIMEOUT_MS } from './server-health'
import { packageIdentity, prepareInstallation, SERVER_PACKAGE_IDENTITY } from './server-package-environment.mts'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { spawnOwnedChild } from '@gugu/session-core/exec'
import { signalProcessDescendantsSync } from '@gugu/session-core/acp/node'
import { redactAll } from '@gugu/session-shared/logger'
import { packageCommand } from './server-account-versions'
import { readAccountActivity } from './server-layout'
import { launcherFact } from '../../shared/launcher-facts'

const STREAM_CHARS = 16_384

/** A cut line can lose the name that marks its value as a credential, so it is dropped. */
function wholeLines(text: string): string {
  if (text.length <= STREAM_CHARS) return text
  const end = text.indexOf('\n')
  return end < 0 ? '' : text.slice(end + 1)
}

/** The last `limit` UTF-8 bytes, starting at a whole character. */
function utf8Tail(text: string, limit: number): string {
  const bytes = Buffer.from(text)
  let start = Math.max(0, bytes.length - limit)
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++
  return bytes.subarray(start).toString()
}

/** Same cold-account smoke as ci-linux-packages.sh, through the target's actual entry. */
export async function checkAccountBoot(binary: string): Promise<void> {
  // The probe's scratch home is deleted with its logs, so a bounded, redacted tail of its output goes with the failure.
  // Each stream is kept and redacted on its own: the other one may print in the middle of a credential line.
  const output = { stdout: '', stderr: '' }
  try {
    // One character over the limit marks a stream that lost its head.
    await bootColdAccount(binary, (stream, chunk) => { output[stream] = (output[stream] + chunk).slice(-STREAM_CHARS - 1) })
  } catch (error) {
    const tail = utf8Tail([output.stdout, output.stderr].map(text => redactAll(wholeLines(text))).filter(Boolean).join('\n'), 4096).trim()
    if (!tail || !(error instanceof Error)) throw error
    throw new Error(`${error.message}\nAccount output:\n${tail}`, { cause: error })
  }
}

async function bootColdAccount(binary: string, collect: (stream: 'stdout' | 'stderr', chunk: string) => void): Promise<void> {
  // Keep the Unix attach socket under this disposable home: a long TMPDIR would move it outside our cleanup.
  const home = fs.mkdtempSync(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'gugu-boot-'))
  const userId = randomUUID()
  const account = path.join(home, 'accounts', userId)
  const data = path.join(account, 'data')
  const ready = Promise.withResolvers<void>()
  const startedAt = Date.now()
  let owned: ReturnType<typeof spawnOwnedChild> | undefined
  let stoppedWindowsProbe = false
  let readiness: ReturnType<typeof setInterval> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const identityFile = path.resolve(path.dirname(binary), '..', 'app', 'dist-electron', SERVER_PACKAGE_IDENTITY)
    if (fs.existsSync(identityFile)) prepareInstallation(home, packageIdentity(JSON.parse(fs.readFileSync(identityFile, 'utf8'))))
    fs.mkdirSync(data, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(account, 'account.json'), '{}', { mode: 0o600 })
    const checkReady = () => {
      if (!owned) return
      const activity = readAccountActivity(data, Date.now(), { pid: owned.child.pid, startedAt })
      if (activity) { ready.resolve(); return }
      try {
        const old = JSON.parse(fs.readFileSync(path.join(data, 'activity.json'), 'utf8')) as { at?: unknown; pid?: unknown; startedAt?: unknown }
        if (typeof old.at === 'number' && (typeof old.pid !== 'number' || typeof old.startedAt !== 'number')) {
          ready.reject(new Error('Target does not publish PID-bound boot readiness; automatic handoff is unsupported'))
        }
      } catch { /* A partial old non-atomic write is not readiness. */ }
    }
    const probe = packageCommand(binary, ['run-account', userId], process.env)
    owned = spawnOwnedChild(probe.executable, probe.args, {
      detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...probe.env, GUGU_SERVER_HOME: home, GUGU_HOME: path.join(account, 'home'),
        GUGU_TASK_HOST_USER_DATA: data, GUGU_USER_DATA_DIR: data,
        GUGU_SERVER_ACCOUNT: userId, GUGU_SERVER_WAIT_PID: '', HOME: home, USERPROFILE: home },
      onError: error => ready.reject(error),
    })
    // Main writes its existing heartbeat only after full account startup, after the early boot log.
    // Drain output; the caller keeps only the tail.
    owned.child.stdout?.setEncoding('utf8').on('data', (chunk: string) => collect('stdout', chunk))
    owned.child.stderr?.setEncoding('utf8').on('data', (chunk: string) => collect('stderr', chunk))
    owned.child.stdout?.on('error', error => ready.reject(error))
    owned.child.stderr?.on('error', error => ready.reject(error))
    owned.child.once('exit', (code, signal) => ready.reject(new Error(`Account boot exited before serving (${code ?? signal})`)))
    readiness = setInterval(checkReady, 200)
    checkReady()
    const bootMs = process.platform === 'win32' ? WINDOWS_ACCOUNT_BOOT_TIMEOUT_MS : 45_000
    timeout = setTimeout(() => ready.reject(new Error(`Account boot did not become ready within ${bootMs}ms`)), bootMs)
    await ready.promise
  } finally {
    if (timeout) clearTimeout(timeout)
    if (readiness) clearInterval(readiness)
    try {
      // Probe tools can detach from run-account's group. Keep their parent chain until this snapshot.
      if (owned?.child.pid !== undefined && owned.child.exitCode === null && owned.child.signalCode === null) {
        if (process.platform === 'win32') stoppedWindowsProbe = true // owned.stop() uses taskkill /T
        else signalProcessDescendantsSync([owned.child.pid], 'SIGKILL')
      }
    } finally {
      try { await owned?.stop({ graceMs: 10_000 }) }
      finally {
        try { fs.rmSync(home, { recursive: true, force: true }) }
        catch (error) { process.stderr.write(`[server] WARN Could not remove account boot scratch directory ${home}: ${String(error)}\n`) }
      }
    }
  }
  // main.ts handles our SIGTERM with exit(143). An unhandled SIGTERM is normal too;
  // SIGKILL or an unrelated fatal exit after the heartbeat is not a successful smoke.
  if (!stoppedWindowsProbe && owned.child.exitCode !== 0 && owned.child.exitCode !== 143 && owned.child.signalCode !== 'SIGTERM') {
    throw new Error(`Account boot exited with code ${owned.child.exitCode}, signal ${owned.child.signalCode}`)
  }
}

type SelftestCheck = { name: string; run: () => void | Promise<void> }
type SelftestResult = { name: string; ok: boolean; error?: string }

async function runChecks(checks: readonly SelftestCheck[]): Promise<SelftestResult[]> {
  const results: SelftestResult[] = []
  for (const check of checks) {
    try {
      await check.run()
      results.push({ name: check.name, ok: true })
    } catch (error) {
      results.push({ name: check.name, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return results
}

function defaultChecks(appPath: string): SelftestCheck[] {
  const checks: SelftestCheck[] = [
    {
      name: 'better-sqlite3',
      run: async () => {
        const mod = (await import('better-sqlite3')) as unknown as { default: new (file: string) => { prepare: (sql: string) => { get: () => unknown }; close: () => void } }
        const db = new mod.default(':memory:')
        try {
          db.prepare('select 1').get()
        } finally {
          db.close()
        }
      },
    },
    { name: 'node-pty', run: async () => void (await import('node-pty')) },
    { name: '@parcel/watcher', run: async () => void (await import('@parcel/watcher')) },
  ]
  const tmux = process.platform === 'win32' ? path.join(appPath, 'psmux-bundle', 'tmux.exe') : path.join(appPath, 'tmux-bundle', 'tmux')
  if (fs.existsSync(tmux)) {
    checks.push({ name: 'tmux', run: () => void execFileSync(tmux, ['-V'], { stdio: 'ignore', timeout: 10_000 }) })
  }
  return checks
}

export async function runSelftest(write: (line: string) => void): Promise<number> {
  const results = await runChecks(defaultChecks(launcherFact('GUGU_TASK_HOST_APP_PATH')))
  for (const result of results) write(`${result.ok ? 'ok  ' : 'FAIL'} ${result.name}${result.error ? `: ${result.error}` : ''}`)
  return results.every((result) => result.ok) ? 0 : 1
}
