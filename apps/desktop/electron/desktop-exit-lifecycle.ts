import type { App } from 'electron'
import { holdSessionStartsForDesktopQuit, runDesktopOwnedShutdown, type DesktopOwnedShutdownDeps } from './desktop-owned-shutdown'
import { noteExitReason } from './lib/exit-reason'
import type { createLogger } from './lib/logger'
import { createRuntimeBeforeQuitHandler, type ShutdownPhaseEvent } from './runtime-quit'
import type { createSquirrelHandoff, UpdateQuit } from './update-quit'

type RuntimeQuitOptions = Parameters<typeof createRuntimeBeforeQuitHandler>[0]

export function createDesktopQuitIntent(
  setQuitting: RuntimeQuitOptions['setQuitting'],
  readSessionBridge: Parameters<typeof holdSessionStartsForDesktopQuit>[0],
): () => void {
  return function noteQuitIntent(): void {
    setQuitting(true)
    holdSessionStartsForDesktopQuit(readSessionBridge)
  }
}

export function createDesktopShutdownPhaseReporter(shutdownLogger: Pick<ReturnType<typeof createLogger>, 'info'>) {
  return function reportShutdownPhase(event: ShutdownPhaseEvent): void {
    const error = event.error ? ` error=${JSON.stringify(event.error)}` : ''
    shutdownLogger.info(event, `[shutdown] phase=${event.phase} state=${event.state} elapsedMs=${event.elapsedMs}${error}`)
  }
}

interface DesktopQuitLifecycleDeps extends Pick<RuntimeQuitOptions,
  'getHost' | 'setQuitting' | 'reportPhase' | 'stopOwnedResources' | 'flushDurableStorage'> {
  app: Pick<App, 'on' | 'getPath'>
  noteQuitIntent: () => void
  invalidateProjection: () => void
  updateQuit: Pick<UpdateQuit, 'noteShutdownStarted' | 'forUpdate'>
  killEnginesOnCrash: (label: string) => void
  squirrelHandoff: Pick<ReturnType<typeof createSquirrelHandoff>, 'exit'>
}

export function installDesktopQuitLifecycle(deps: DesktopQuitLifecycleDeps): void {
  // 正常退出:留一句,下次开机收残据此说「重启打断了这一轮」,❌ 说成没正常退出。
  deps.app.on('before-quit', () => noteExitReason(deps.app.getPath('userData'), 'restart'))
  deps.app.on('before-quit', createRuntimeBeforeQuitHandler({
    getHost: deps.getHost,
    setQuitting: (value) => {
      deps.setQuitting(value)
      if (value) deps.noteQuitIntent()
      if (value) deps.invalidateProjection()
      // @@@5793 停机已经开始,看门狗的使命结束 —— 别在停机中途再捅一次 app.quit()。
      if (value) deps.updateQuit.noteShutdownStarted()
    },
    exit: (code) => {
      // The hard exit below skips will-quit, so the owned-process reap runs here too: whatever the bounded stop left
      // running (a worker past its grace, with the agent CLIs under it) goes now instead of outliving the app.
      deps.killEnginesOnCrash('quit')
      const hardExit = (): never =>
        (process as NodeJS.Process & { reallyExit: (exitCode: number) => never }).reallyExit(code)
      deps.squirrelHandoff.exit(deps.updateQuit.forUpdate, hardExit)
    },
    warn: (message) => console.warn(message),
    reportPhase: deps.reportPhase,
    stopOwnedResources: deps.stopOwnedResources,
    flushDurableStorage: deps.flushDurableStorage,
  }))
}

export function createDesktopOwnedResourceStopper(readDeps: () => DesktopOwnedShutdownDeps) {
  return function stopDesktopOwnedResources(): Promise<void> {
    return runDesktopOwnedShutdown(readDeps())
  }
}

export function createDesktopRemoteTunnelReaper(
  readCloseTunnelMachines: () => (() => void) | null,
  readEndpoint: () => { stop(): void } | null,
): () => void {
  return () => {
    readCloseTunnelMachines()?.()
    readEndpoint()?.stop()
  }
}
