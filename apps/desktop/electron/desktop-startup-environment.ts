import { app } from 'electron'
import { copyFileSync, existsSync, mkdirSync, renameSync } from 'fs'
import { homedir } from 'os'
import { dirname, join, resolve } from 'path'
import { resolveGuguHome } from '@gugu/core'
import { tierSuffix } from '@gugu/core/shared/ui/guguLink'
import { isDevtoolsLocked } from './devtools-lock'
import type { createLogger } from './lib/logger'
import { pinDesktopPointerMedia } from './linux-pointer-media'
import { getArgValue } from './process-args'
import { configureOwnServer } from './own-server-host'
import { OWN_SERVER_ENV } from '@gugu/core/cloud/ownServer'
import { enterUserDataDirectory } from './working-directory'
import { dataPath } from '@gugu/core/local/state/localData'

/** This computer's data folder, before a typed server moves the launch into a folder of its own. */
let computerData: { userData: string; isolated: boolean }

export function configureDesktopUserData(
  serverMode: boolean,
  writeSharedUserDataPointer: (directory: string) => void,
): void {
  const userDataDir = getArgValue('--user-data-dir') ?? process.env.GUGU_USER_DATA_DIR
  // Resolve a relative override before leaving the launch directory.
  if (userDataDir) app.setPath('userData', resolve(userDataDir))
  computerData = { userData: app.getPath('userData'), isolated: Boolean(userDataDir) }
  // @@@own-server - a typed server moves this launch to that server's data directory, treated like an isolated
  // profile from here on. Server processes inherit both from the window that spawned them.
  const ownDirectory = serverMode ? undefined : configureOwnServer()
  if (!serverMode) {
    const directory = app.getPath('userData')
    // @@@app-cwd Leave the launch directory before starting children. On Windows it can be the installation directory.
    enterUserDataDirectory(directory)
    // @@@5080 Read the directory after setPath so desktop and headless see the same sessions.
    // Only the default desktop owns the headless pointer. An isolated profile may disappear after testing.
    if (!userDataDir && !ownDirectory) writeSharedUserDataPointer(directory)
  }
}

/** The Gugu home of a launch on the built-in server: the computer's, whichever server is typed (a typed one moves
 * GUGU_HOME, never this). */
function computerGuguHome(tier: string, env: NodeJS.ProcessEnv): string {
  const chosen = env[OWN_SERVER_ENV] ? env.GUGU_OWN_SERVER_LAUNCH_HOME : env.GUGU_HOME
  if (chosen) return chosen
  if (computerData.isolated) return dataPath(computerData.userData, 'gugu-home')
  return tier === 'production' ? resolveGuguHome({ ...env, GUGU_HOME: '' }) : join(homedir(), `.gugu${tierSuffix(tier)}`)
}

// @@@tmux-outside-appimage - An AppImage's files sit in a mount that goes when the app quits. A tmux server run from it
// outlives the app and dies (SIGBUS, with every session on it) at the next page it has to read back. So Linux runs a copy
// under the Gugu home; replacing it by rename leaves a running server its own file.
function copyOfTmux(bundled: string, guguHome: string): string {
  // Not `bin`: that directory leads every agent's PATH, and this tmux must not hide the person's own.
  const directory = join(guguHome, 'tmux-bundle')
  mkdirSync(directory, { recursive: true })
  const copy = join(directory, 'tmux')
  const temporary = `${copy}.${process.pid}`
  copyFileSync(bundled, temporary)
  renameSync(temporary, copy)
  return copy
}

export function configureDesktopRuntimeEnvironment(
  tier: string,
  distribution: string,
  log: (message: string) => void,
): void {
  const env = process.env
  const window = env.GUGU_SERVER_MODE !== '1'
  // @@@home-unify Desktop, CLI and runtime share the default account home. Test profiles keep a private home.
  const computerHome = computerGuguHome(tier, env)
  // Where the programs Gugu installs live (managed-agent-home.ts @@@computer-agents). Worked out at every start of the
  // window; its account processes inherit it.
  if (window) env.GUGU_TOOLS_HOME = computerHome
  if (!env.GUGU_HOME) {
    const legacy = dataPath(app.getPath('userData'), 'gugu-home')
    const home = computerHome
    if (legacy !== home && existsSync(legacy) && !existsSync(home)) {
      mkdirSync(dirname(home), { recursive: true })
      renameSync(legacy, home)
    }
    env.GUGU_HOME = home
  }
  // @@@tmux-socket-isolation Keep Gugu sessions off the user's default tmux socket, with a separate label per tier.
  if (!env.GUGU_TMUX_SOCKET_LABEL) env.GUGU_TMUX_SOCKET_LABEL = `gugu${tierSuffix(tier)}`
  // @@@spawn-tmux-bin Prefer the bundled executable so an app launch works without the shell's PATH.
  // @@@from-the-run-before - "Restart to update" starts the new version with the old one's environment, so the window
  // is handed paths into the app that just quit (on Linux, into an AppImage mount that is gone; released builds put
  // tmux's there). The window works out its own; a server-mode process keeps what this run's window handed it.
  // The question is which process this is, so not `screenOf()`: an account process has a window too but is not it.
  if (window) delete env.GUGU_MCP_STDIO_RELAY_ENTRY // session-plugins' GUGU_MCP_STDIO_RELAY_ENTRY_ENV, set only if empty
  if (!env.GUGU_TMUX_BIN || (window && env.GUGU_TMUX_BIN.endsWith(join('tmux-bundle', 'tmux')))) {
    const resources = app.isPackaged ? process.resourcesPath : app.getAppPath()
    const bundledTmux = process.platform === 'win32'
      ? join(resources, 'psmux-bundle', 'tmux.exe')
      : join(resources, 'tmux-bundle', 'tmux')
    if (existsSync(bundledTmux)) {
      env.GUGU_TMUX_BIN = process.platform === 'linux' ? copyOfTmux(bundledTmux, env.GUGU_HOME) : bundledTmux
      log(`[tmux] using bundled tmux: ${env.GUGU_TMUX_BIN}`)
    }
  }
  // @@@account-process-default (shuxue msg:11249262): every build runs each signed-in account in a process of its own
  // (account-process-mode.ts), so the menu switches between accounts. Code a window shares with other hosts reads this
  // variable to know it is that window.
  env.GUGU_ACCOUNT_PROCESS_MODE = '1'
  // @@@tier-device-id #523 Core includes the build tier so live and beta register separately. Production keeps the legacy device id.
  if (!env.GUGU_TIER) env.GUGU_TIER = tier
  // @@@fleet-version #663 Report the actual build in heartbeat capabilities for the devices list and
  // rollout tracking (#966). Override stale parent values; other account hosts inherit these variables.
  env.GUGU_APP_VERSION = app.getVersion()
  env.GUGU_BUILD_DISTRIBUTION = distribution
  // Use the resolved window profile, including --user-data-dir. Account processes inherit it.
  if (window && isLocalBetaProfile(distribution, env)) {
    env.GUGU_USER_DATA_DIR = app.getPath('userData')
  }
}

export function configureDesktopLaunchSwitches(devtoolsLockLogger: Pick<ReturnType<typeof createLogger>, 'warn'>): void {
  // Electron 45's official unresponsive-frame stack collector requires this Blink feature.
  const features = app.commandLine.getSwitchValue('enable-features').split(',').filter(Boolean)
  app.commandLine.appendSwitch('enable-features', [...new Set([...features, 'DocumentPolicyIncludeJSCallStacksInCrashReports'])].join(','))
  // @@@yatu-cdp The UI test browser can opt in via GUGU_DEBUG_PORT. CDP stays off by default.
  // @@@devtools-lock Locked builds refuse an explicit debug port. Install launch switches before app readiness.
  if (process.env.GUGU_DEBUG_PORT) {
    if (isDevtoolsLocked()) {
      // ❌ Log an explicitly rejected debug port. Silence would lead someone debugging to a port that never opened.
      devtoolsLockLogger.warn(
        { port: process.env.GUGU_DEBUG_PORT },
        '装机包忽略 GUGU_DEBUG_PORT:CDP 端口在锁定态下一律不开',
      )
    } else {
      app.commandLine.appendSwitch('remote-debugging-port', process.env.GUGU_DEBUG_PORT)
    }
  }
  // #7199 Unpackaged voice-note tests can supply a recording without the real microphone or OS consent prompt.
  if (process.env.GUGU_FAKE_MICROPHONE_FILE?.trim() && !app.isPackaged) {
    app.commandLine.appendSwitch('use-fake-device-for-media-stream')
    app.commandLine.appendSwitch('use-file-for-fake-audio-capture', process.env.GUGU_FAKE_MICROPHONE_FILE.trim())
    // 音频服务的沙箱不让它读那个文件(「Failed to read … as input」,读出来全是静音)。
    app.commandLine.appendSwitch('disable-features', 'AudioServiceSandbox')
  }
  // @@@5637 Keep pin/archive hover actions visible on VNC/X11 desktops that report pointer:none.
  pinDesktopPointerMedia(app.commandLine)
  // @@@no-renderer-ax Avoid background accessibility-tree work at the cost of screen-reader access to web content.
  // A platform accessibility client can leave the Chromium tree enabled after one read. Even an idle animated window then recalculates and serializes the tree every frame.
  app.commandLine.appendSwitch('disable-renderer-accessibility')
}

function isLocalBetaProfile(distribution: string, env: NodeJS.ProcessEnv) {
  return distribution === 'local' && env.GUGU_TIER === 'beta' && env.GUGU_DB_TARGET === 'shared-test'
}
