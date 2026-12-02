import { app } from 'electron'
import { classifyFatal, recordFatalSync } from './lib/fatal-triage'
import { createLogger } from './lib/logger'
import { createFatalExit } from './process-exit'
import { resumeAllCodexAppServerTurnWaiters } from './sessionpage/codex-app-server-delivery'

interface DesktopProcessFailureDeps {
  logDir: string
  killEnginesOnCrash: (label: string) => void
  flushStorage: () => void
}

export function installDesktopProcessFailureHandlers({
  logDir, killEnginesOnCrash, flushStorage,
}: DesktopProcessFailureDeps): void {
  process.on('SIGCONT', () => {
    // Node timers resume with wall-clock debt after SIGSTOP. Provider turn
    // completion waiters must not consume that debt as a lost turn.
    resumeAllCodexAppServerTurnWaiters()
  })
  // Keep a single handler for each process event, with the existing structured logs.
  process.on('uncaughtException', createFatalExit({
    classify: classifyFatal,
    record: (entry) => recordFatalSync({ dir: logDir, ...entry }),
    logger: createLogger('process'),
    reap: killEnginesOnCrash,
    flushStorage,
    exit: (code) => process.exit(code),
  }))
  process.on('unhandledRejection', (reason) => {
    // Rejections remain visible after log rotation without triggering fatal process cleanup.
    recordFatalSync({ dir: logDir, verdict: classifyFatal(reason), source: 'unhandledRejection', err: reason })
    createLogger('process').error({ reason }, '未处理的 Promise 拒绝')
  })
  // Last reap before exit. The graceful stop may already have cleared the owned engines.
  app.on('will-quit', () => {
    killEnginesOnCrash('will-quit')
  })
}
