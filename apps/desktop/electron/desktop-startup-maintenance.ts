import { app } from 'electron'
import { resolveGuguHome } from '@gugu/core'
import { reapResidualEngineGroupsOnce, createReapDeps, describeReapSummary } from './enginePidReap'
import { createLogger } from './lib/logger'
import { removeLegacyBrowserLogins } from './lib/remove-legacy-browser-logins'
import { removeLegacyAssistantPanelState } from './lib/remove-legacy-assistant-panel-state'
import { removeRetiredCodexCapabilityRuns } from './sessionpage/codex-app-server-transport'
import { sweepStalePlatformSettingsFiles } from './sessionpage/sessionpage-platform-model'
import { startTmuxBackendStartupSweep } from './sessionpage/tmux-backend'

interface StartupMaintenanceLog {
  log: (message: string) => void
  error: (message: string, ...details: unknown[]) => void
}

export async function reapDesktopStartupEngines(log: StartupMaintenanceLog): Promise<void> {
  // @@@2125①b / @@@2146② — finish residual group reap before this run can spawn an engine.
  // ownerMainPid plus the pidfile's recorded endpoint protect live foreign groups; the spawn
  // latch remains a final fail-safe against future ordering regressions, not the normal path for
  // postponing cleanup.
  // @@@3890⑦ 回收是尽力而为的清扫,**任何结果都不阻断启动**(理由见 describeReapSummary 的注释:
  // 之前 retained>0 会 throw 进这条没有 catch 的链,把 app 变成没窗口没托盘、还占着单实例锁的活死人,
  // 且下次启动同一个孤儿组还在、照样起不来)。
  try {
    const { info, warning } = describeReapSummary(await reapResidualEngineGroupsOnce(createReapDeps()))
    if (info) log.log(info)
    // #6264 推理后台住在 tmux 里的那几台(codex app-server / opencode serve / droid daemon):终端会话已经不在的是孤儿,
    // 收掉;终端还在的留着,等会话被打开或被投递唤醒时接回。只在启动时跑一次(一次 tmux list-sessions),❌ 轮询。
    startTmuxBackendStartupSweep()
    if (warning) log.error(warning)
  } catch (error) {
    createLogger('engine-reap').error({ err: error }, '启动回收自身失败,残留留待下轮')
  }
}

export async function removeRetiredDesktopCodexRuns(log: StartupMaintenanceLog): Promise<void> {
  try {
    const retired = await removeRetiredCodexCapabilityRuns(process.env)
    if (retired.found > 0) {
      log.log(`[codex-app-server] retired capability runs removed=${retired.removed}/${retired.found}`)
    }
  } catch (error) {
    log.error('[codex-app-server] retired capability run cleanup failed:', error)
  }
}

export function sweepDesktopStartupSettings(reportError: StartupMaintenanceLog['error']): void {
  // @@@2503 同一条理由的孪生:上一轮被硬杀的进程会把带中转令牌的 `--settings` 覆盖文件留在 tmpdir。
  // 令牌本身有硬过期(续期靠活着的进程驱动),但 0600 挡不住同一账号下的其它程序,没有理由留到自然过期。
  // fire-and-forget、不阻塞启动;只收「写它的那个 pid 已经不在」的文件,不误删同机另一个实例正在用的。
  void sweepStalePlatformSettingsFiles()
    .catch((err) => { reportError('[sessionpage] stale settings sweep failed:', err) })
}

export function acquireDesktopInstance(serverMode: boolean): boolean {
  if (!app.requestSingleInstanceLock()) {
    if (serverMode) process.stderr.write(`[server] 这个数据目录上已经有一个咕咕 server 在跑(${app.getPath('userData')})\n`)
    app.quit()
    return false
  }
  const migrationLog = createLogger('browser/saved-login-migration')
  removeLegacyBrowserLogins(app.getPath('userData'), {
    info: (message, fields) => migrationLog.info(fields ?? {}, message),
    warn: (message, fields) => migrationLog.warn(fields ?? {}, message),
  })
  const panelMigrationLog = createLogger('assistant-panel/migration')
  removeLegacyAssistantPanelState(resolveGuguHome(process.env), {
    info: (message, fields) => panelMigrationLog.info(fields ?? {}, message),
    warn: (message, fields) => panelMigrationLog.warn(fields ?? {}, message),
  })
  return true
}
