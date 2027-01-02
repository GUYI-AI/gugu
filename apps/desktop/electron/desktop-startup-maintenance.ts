import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { humanAuthSessionFile, resolveGuguHome } from '@gugu/core'
import { AGENT_HOMES_DIRNAME, agentHomesHome } from '@gugu/session-core/agents/plugins'
import { reapResidualEngineGroupsOnce, createReapDeps, describeReapSummary } from './enginePidReap'
import { createLogger } from './lib/logger'
import { removeLegacyBrowserLogins } from './lib/remove-legacy-browser-logins'
import { removeLegacyAssistantPanelState } from './lib/remove-legacy-assistant-panel-state'
import { removeRetiredCodexCapabilityRuns } from './sessionpage/codex-app-server-transport'
import { sweepStalePlatformSettingsFiles } from './sessionpage/sessionpage-platform-model'
import { sweepStoppedTerminalFiles } from './sessionpage/terminal-files'
import { startTmuxBackendStartupSweep } from './sessionpage/tmux-backend'
import { homePath } from '@gugu/core/local/state/localData'
import { accountProcessModeOn } from '../shared/account-process-mode'
import { keepAccountsBefore } from './account-process/window-data-carry'

type StartupMaintenanceLog = { log: (message: string) => void; error(message: string, ...details: unknown[]): void }

export async function reapDesktopStartupEngines(log: StartupMaintenanceLog): Promise<void> {
  // @@@2125/@@@2146 Reap before spawning to avoid races. Ownership and endpoint checks protect live hosts; failures leave startup running.
  try {
    const { info, warning } = describeReapSummary(await reapResidualEngineGroupsOnce(createReapDeps()))
    if (info) log.log(info)
    if (warning) log.error(warning)
  } catch (error) {
    createLogger('engine-reap').error({ err: error }, '启动回收自身失败,残留留待下轮')
  }
  // #6264 Sweep tmux once and leave surviving terminal sessions available for reconnect.
  startTmuxBackendStartupSweep()
}

export async function removeRetiredDesktopCodexRuns(log: StartupMaintenanceLog): Promise<void> {
  try {
    const retired = await removeRetiredCodexCapabilityRuns(process.env)
    if (retired.found > 0) log.log(`[codex-app-server] retired capability runs removed=${retired.removed}/${retired.found}`)
  } catch (error) {
    log.error('[codex-app-server] retired capability run cleanup failed:', error)
  }
}

export function sweepDesktopStartupSettings(reportError: StartupMaintenanceLog['error']): void {
  // @@@2503 Remove abandoned settings files asynchronously; live writers' settings stay in place.
  // A hard-killed process can leave a relay credential in 0600 settings. Another process of the same user can still read it until expiry.
  void sweepStoppedTerminalFiles().catch(err => reportError('[sessionpage] terminal file sweep failed:', err))
  void sweepStalePlatformSettingsFiles(undefined, app.getPath('userData')).catch(err => reportError('[sessionpage] stale settings sweep failed:', err))
}

/**
 * @@@claude-last-account - Claude's sign-in in use is one per computer, and earlier builds did not record whose it is. An
 * account claims it when it first uses Claude (claude-home.ts @@@claude-account-home), which may be after a switch: the account signed in
 * when this build first starts is kept here once, before the page signs anyone in, where that claim writes its record.
 * Nobody signed in then is recorded too: that root has no known owner, and nobody takes it.
 */
function keepLastAccountForClaude(lastAccount: string, warn: (message: string, fields?: object) => void): void {
  const home = homePath(agentHomesHome(process.env), AGENT_HOMES_DIRNAME, 'claude')
  const file = join(home, 'live-account.json')
  if (!existsSync(home) || existsSync(file)) return
  try {
    writeFileSync(file, JSON.stringify({ lastAccount }), { mode: 0o600 })
  } catch (error) {
    warn('The account signed in last could not be kept', { error: String(error) })
  }
}

function accountSignedInLast(warn: (message: string, fields?: object) => void): string {
  const signedIn = humanAuthSessionFile()
  try {
    const id = existsSync(signedIn) ? (JSON.parse(readFileSync(signedIn, 'utf8')) as { user_id?: unknown }).user_id : ''
    return typeof id === 'string' ? id : ''
  } catch (error) {
    warn('The account signed in last could not be read', { error: String(error) })
    return ''
  }
}

export function acquireDesktopInstance(serverMode: boolean): boolean {
  if (!app.requestSingleInstanceLock()) {
    if (serverMode) process.stderr.write(`[server] 这个数据目录上已经有一个咕咕 server 在跑(${app.getPath('userData')})\n`)
    app.quit()
    return false
  }
  const claudeLog = createLogger('claude/last-account')
  if (!serverMode) {
    const warn = (message: string, fields?: object) => claudeLog.warn(fields ?? {}, message), last = accountSignedInLast(warn)
    keepLastAccountForClaude(last, warn)
    if (accountProcessModeOn()) {
      try {
        if (keepAccountsBefore(app.getPath('userData'), last)) claudeLog.info({}, 'The account signed in has no folder of its own yet; it counts as one this computer had before')
      } catch (error) { warn('The accounts this computer has could not be kept', { error: String(error) }) }
    }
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
