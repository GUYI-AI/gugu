import { app } from 'electron'
import type { DeviceRuntimeHost } from '@gugu/core'
import { noteExitReason } from './lib/exit-reason'
import { EXIT_RESTART, isSingleServerRun } from './server/server-exit'
import { singleServerUpdater } from './server/server-updater'
import type { createSignalExit } from './signal-exit'

interface DesktopServerUpdateDeps {
  loadEmdashBridge: () => typeof import('./sessionpage/emdash-main-bridge') | null
  stopServerActivity: () => void
  startServerActivity: () => void
  currentDeviceRuntimeHost: () => DeviceRuntimeHost | null
  exitOnSignal: ReturnType<typeof createSignalExit>['exitOnSignal']
}

export function installDesktopServerUpdateRuntime(deps: DesktopServerUpdateDeps): void {
  const serverVersionSwitchActivity = () => deps.loadEmdashBridge()?.sessionpageVersionSwitchActivity?.()
  if (isSingleServerRun()) singleServerUpdater()?.bindRuntime({
    // A5 includes work pending hydration and authorization; do not sample activity.json.
    isBusy: () => serverVersionSwitchActivity()?.busy ?? true,
    versionSwitchActivity: serverVersionSwitchActivity,
    beforeSwitch: () => { deps.stopServerActivity(); return () => deps.startServerActivity() },
    announce: () => deps.currentDeviceRuntimeHost()?.notifyHostInfoChanged() ?? Promise.resolve(),
    shutdown: () => {
      noteExitReason(app.getPath('userData'), 'update')
      deps.exitOnSignal('SIGTERM', EXIT_RESTART)
    },
  })
}
