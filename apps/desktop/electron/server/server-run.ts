/** One installation, one signed-in account, one long-lived server process. */
import path from 'node:path'
import fs from 'node:fs'
import { claimHomeLock, legacyGuardActive, markServerReady, ownsHomeLock } from './server-startup'
import { EXIT_CONFIG } from './server-exit'
import { applyLoginShell, clearStopped, liveKeeperPid, markStopped, startKeeper } from './server-keeper'
import { readServerAccount, serverHome, supervisorDataDir } from './server-layout'
import { managedLayout, startServerUpdater } from './server-updater'
import { repairLegacyServerLaunchers } from './server-installation'
import { repairServiceDefinition } from './server-service'
import { removeLegacyBrowserLogins } from '../lib/remove-legacy-browser-logins'
import { rotateByCopyTruncate, SERVICE_LOG_CHECK_MS } from './server-log-rotate'
import { SUPERVISOR_HEALTH_MS, writeSupervisorHealth } from './server-health'
import { killServerDescendantsSync } from './server-processes'
import { launcherFact } from '../../shared/launcher-facts'

export async function runSingleServer(prepare: () => void, runAccount: (userId: string, directory: string) => Promise<void>): Promise<void> {
  const home = serverHome()
  const warn = (message: string): void => { process.stderr.write(`[server] ${message}\n`) }
  const exitServer = (code: number): never => {
    try { killServerDescendantsSync() }
    catch (error) { warn(`Could not reap server subprocesses: ${String(error)}`) }
    process.exit(code)
  }
  const exitConfig = (message: string): never => {
    warn(message)
    // A deployed rollback guard can still hand control back to the old multi-account server.
    if (legacyGuardActive(home)) exitServer(1)
    if (process.env.GUGU_SERVER_SUPERVISED !== 'systemd') markStopped(home)
    return exitServer(EXIT_CONFIG)
  }
  const layout = prepareInstallation()
  const startedAt = Date.now()
  const health = () => {
    if (ownsHomeLock(home) === false) {
      warn('Installation lock ownership was lost; stopping this server.')
      exitServer(EXIT_CONFIG)
    }
    writeSupervisorHealth(home, { version: launcherFact('GUGU_TASK_HOST_VERSION'), pid: process.pid, startedAt })
  }
  health()
  setInterval(health, SUPERVISOR_HEALTH_MS).unref()
  const readCurrent = () => {
    try { return readServerAccount() }
    catch (error) { return exitConfig(error instanceof Error ? error.message : String(error)) }
  }
  const currentAccount = readCurrent()
  if (currentAccount) removeLegacyBrowserLogins(currentAccount.dataDir, { info: warn, warn })

  const stopWhileWaiting = (): void => {
    if (!['systemd', 'launchd'].includes(process.env.GUGU_SERVER_SUPERVISED ?? '')) markStopped(home)
    exitServer(143)
  }
  const crashWhileWaiting = (error: Error): void => {
    warn(`Uncaught exception before account startup: ${error.message}`)
    exitServer(1)
  }
  process.once('uncaughtException', crashWhileWaiting)
  process.on('SIGTERM', stopWhileWaiting).on('SIGINT', stopWhileWaiting)
  const restartWhileWaiting = (): void => { exitServer(75) }
  process.on('SIGUSR2', restartWhileWaiting)
  const signedInAccount = () => { const current = readCurrent(); return current?.signedIn ? current : null }
  let account = signedInAccount()
  if (process.platform !== 'win32' && !process.env.GUGU_SERVER_SUPERVISED && layout && liveKeeperPid(home) === null) {
    startKeeper({ home, logFile: path.join(supervisorDataDir(), 'logs/service.log'), adoptPid: process.pid })
  }
  if (!account) {
    markServerReady(home)
    process.stdout.write('[server] Not signed in; waiting for login.\n')
  }
  let bootingAccount = Boolean(account)
  const logUpdate = (message: string, fields?: Record<string, unknown>) => warn(`${message}${fields ? ` ${JSON.stringify(fields)}` : ''}`)
  const updater = startServerUpdater({ isBusy: () => bootingAccount, shutdown: restartWhileWaiting, log: { info: logUpdate, warn: logUpdate } })
  process.on('exit', () => updater.dispose())
  while (!account) {
    await new Promise(resolve => setTimeout(resolve, 3_000))
    account = signedInAccount()
  }
  process.removeListener('SIGTERM', stopWhileWaiting).removeListener('SIGINT', stopWhileWaiting)
    .removeListener('SIGUSR2', restartWhileWaiting)
    .removeListener('uncaughtException', crashWhileWaiting)
  bootingAccount = true
  await runAccount(account.userId, account.dir)

  function prepareInstallation() {
    const release = claimHomeLock(home)
    if (!release) {
      let holder: number | null = null
      try { holder = Number(fs.readFileSync(path.join(home, 'data/server.lock'), 'utf8')) } catch { /* The holder may have just exited. */ }
      warn(`Another server already holds this installation’s lock (pid ${holder && Number.isInteger(holder) ? holder : 'unknown'})`)
      return exitServer(EXIT_CONFIG)
    }
    process.on('exit', release)
    prepare()
    const layout = managedLayout()
    if (layout) {
      try { fs.rmSync(path.join(home, 'versions/.prepared', path.basename(layout.running)), { force: true }) }
      catch (error) { warn(`Could not release the installation lease: ${String(error)}`) }
    }
    repairServiceDefinition(warn)
    try { repairLegacyServerLaunchers(home) } catch (error) { warn(`Could not repair the legacy command: ${String(error)}`) }
    clearStopped(home)
    // systemd uses journald; launchd and the keeper still need append-safe stdout rotation.
    if (process.env.GUGU_SERVER_SUPERVISED !== 'systemd') {
      const rotateLog = () => { rotateByCopyTruncate(path.join(home, 'data/logs/service.log')) }
      rotateLog()
      setInterval(rotateLog, SERVICE_LOG_CHECK_MS).unref()
    }
    if (process.platform === 'win32') {
      // Node cannot send graceful signals on Windows. Reuse the keeper's stop flag
      // and the same shutdown handlers as POSIX, including the pre-login wait.
      const timer = setInterval(() => {
        if (!fs.existsSync(path.join(home, 'data', 'stopped')) || !process.listenerCount('SIGTERM')) return
        clearInterval(timer)
        process.emit('SIGTERM')
      }, 500)
      timer.unref()
    } else applyLoginShell(home)
    return layout
  }
}
