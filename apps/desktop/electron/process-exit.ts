// Process exits and native process-group reaping, wired by main.
import type { App } from 'electron'
import { classifyFatal, recordFatalSync } from './lib/fatal-triage'
import { createLogger } from './lib/logger'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { killAllWorkersSync } from '@gugu/session-wire/worker'
import { signalProcessDescendantsSync } from '@gugu/session-core/acp/node'
import { killServerDescendantsSync } from './server/server-processes'

interface ExitLogger {
  info: (detail: Record<string, unknown>, message: string) => void
  error: (detail: Record<string, unknown>, message: string) => void
}

/** One native leg Desktop owns, reaped by name. */
type NativeLeg = readonly [leg: string, run: () => void]

// Reap host processes first, then main's native legs, continuing after a failed leg.
// #5163 Append the probe synchronously so it survives immediate process exit.
// ❌ A native leg cannot rely on its own exit hook. Add it to the central reap list, and keep processing the list if one leg fails.
export function createNativeLegReap(deps: { logDir: string; serverMode: boolean; logger: ExitLogger; legs: () => readonly NativeLeg[] }): (label: string) => void {
  return (label) => {
    const reap = (leg: string, run: () => void) => {
      try {
        run()
      } catch (err) {
        deps.logger.error({ err, label, leg }, 'native leg process-group reap failed')
      }
    }
    const writeProbe = (phase: 'begin' | 'done') => {
      try {
        appendFileSync(join(deps.logDir, 'reap-probe.log'), `${new Date().toISOString()} reap-${phase.padEnd(5)} label=${label}\n`)
      } catch { /* 探针不许反噬关停 */ }
    }
    writeProbe('begin')
    deps.logger.info({ label }, 'native leg reap: begin')
    reap('host-processes', () => killAllWorkersSync(pids => deps.serverMode
      ? killServerDescendantsSync(pids) : signalProcessDescendantsSync(pids, 'SIGKILL')))
    for (const [leg, run] of deps.legs()) reap(leg, run)
    deps.logger.info({ label }, 'native leg reap: done')
    writeProbe('done')
  }
}

/**
 * uncaughtException。@@@4965 - 先同步落盘再决定去留:pino 是异步写,`process.exit(1)` 之后永远 flush 不到。
 * 合盖睡眠/断网抛出的 net::ERR_* 与超时不是「程序坏了」:fail loud 照旧(响亮记账 + 崩溃文件留痕),但❌ 不拿进程陪葬。
 */
export function createFatalExit<Verdict extends string>(deps: {
  classify: (err: unknown) => Verdict
  record: (entry: { verdict: Verdict; source: 'uncaughtException'; err: unknown }) => void
  logger: { error: (detail: Record<string, unknown>, message: string) => void }
  reap: (label: string) => void
  /** Writes what is still held for the disk (view state is written behind): a crash skips the quit cleanup. */
  flushStorage: () => void
  exit: (code: number) => void
}): (err: unknown) => void {
  return (err) => {
    const verdict = deps.classify(err)
    deps.record({ verdict, source: 'uncaughtException', err })
    if (verdict === 'environment') {
      deps.logger.error({ err }, '未捕获异常判为环境故障(网络/电源)— 已记账,进程继续')
      return
    }
    deps.logger.error({ err }, '未捕获异常 — 收引擎进程组后退出')
    try {
      deps.flushStorage()
    } catch (flushError) {
      deps.logger.error({ err: flushError }, 'storage flush on crash failed')
    }
    deps.reap('uncaughtException')
    deps.exit(1) // fail loud:非零退出,别把崩溃咽下装没事
  }
}

/**
 * A single-run server that no longer owns its installation lock stops: another one owns this home now. Nothing held for
 * the disk is written on the way out — the database belongs to the process that took the lock.
 */
export function stopOnLostLock(deps: {
  singleRun: () => boolean
  ownsHomeLock: () => boolean | undefined
  logger: { error: (message: string) => void }
  reap: (label: string) => void
  exit: (code: number) => void
  exitCode: number
}): void {
  if (deps.singleRun() && deps.ownsHomeLock() === false) {
    deps.logger.error('Installation lock ownership was lost; stopping this server.')
    deps.reap('lock-lost')
    deps.exit(deps.exitCode)
  }
}

export function createStartupFailureHandler(deps: {
  contentsRequested: () => boolean
  logger: () => Pick<ExitLogger, 'error'>
  reap: (label: string) => void
  exit: (code: number) => void
}): (error: unknown) => void {
  // #3890 Release the singleton lock on a failed boot when there is no usable UI yet.
  // #6295 A hidden window only counts after loading its contents.
  // Without this handler a boot rejection only logged, leaving an unusable process holding the singleton lock. Another launch could not recover it.
  return (error) => {
    deps.logger().error({ err: error }, '启动链失败')
    if (deps.contentsRequested()) return
    deps.reap('startup-failure')
    deps.exit(1)
  }
}

export function watchDesktopChildProcesses(app: App, isQuitting: () => boolean, log: Pick<ReturnType<typeof createLogger>, 'warn'>): void {
  // GPU / 网络 / 工具进程异常退出:Chromium 自己会重启它们,但不记下来就没有证据 ——
  // 2026-10-14 小鸟变成「坏画布」白块时,无从判断 GPU 那一侧当时出过什么事。正常收掉的、退出途中被收掉的不记。
  app.on('child-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || isQuitting()) return
    log.warn(
      { type: details.type, reason: details.reason, exitCode: details.exitCode, name: details.name, serviceName: details.serviceName },
      '子进程异常退出',
    )
  })
}

export function installDesktopProcessFailureHandlers(logDir: string, reap: (label: string) => void, flushStorage: () => void): void {
  // @@@logging(#2382)- 就地升级成结构化,❌ 不另起一对处理器(那会让每次崩溃出现两行两套措辞)。
  process.on('uncaughtException', createFatalExit({
    classify: classifyFatal,
    record: (entry) => recordFatalSync({ dir: logDir, ...entry }),
    logger: createLogger('process'),
    reap,
    flushStorage,
    exit: (code) => process.exit(code),
  }))
  process.on('unhandledRejection', (reason) => {
    // 不退出(未必致命),仅让原本静默的 rejection 可见(fail loud);引擎清扫留给真正的致命/信号路径。
    // 落盘同样走 crash 文件:进程重启后主日志会被下次启动轮转掉,而这些拒绝是排障的第一现场。
    recordFatalSync({ dir: logDir, verdict: classifyFatal(reason), source: 'unhandledRejection', err: reason })
    createLogger('process').error({ reason }, '未处理的 Promise 拒绝')
  })
}
