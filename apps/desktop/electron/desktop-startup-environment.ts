import { app } from 'electron'
import { existsSync, mkdirSync, renameSync } from 'fs'
import { homedir } from 'os'
import { dirname, join, resolve } from 'path'
import { resolveGuguHome } from '@gugu/core'
import { tierSuffix } from '@gugu/core/shared/ui/guguLink'
import { writeSharedUserDataPointer } from './sessionpage/host-api/resources'
import { getArgValue } from './process-args'
import { enterUserDataDirectory } from './working-directory'

export function configureDesktopUserData(serverMode: boolean): string | undefined {
  const userDataDir = getArgValue('--user-data-dir') ?? process.env.GUGU_USER_DATA_DIR
  if (userDataDir) {
    // Absolute before the working directory moves into it (below): a relative one would mean something else afterwards.
    app.setPath('userData', resolve(userDataDir))
  }
  // @@@app-cwd - leave the launch directory (on Windows: the install directory) before anything is started.
  if (!serverMode) enterUserDataDirectory(app.getPath('userData'))
  // @@@5080 把**解析之后**的 userData 真值留给同机的无头宿主,让「桌面版 / 网页版」看同一份会话
  // (owner:「我以为只是换个视窗」)。必须在上面的 setPath 之后取 —— 取早了就写下了被覆盖前的路径。
  // ⚠️ 隔离实例(e2e / 双开)带着自己的 --user-data-dir,❌ 不该把机器级指针改写成它们的临时目录:
  // 那会让下一个无头宿主指向一个用完就删的目录。所以只有跑在默认目录上的那个实例才写。
  // server 用自己的数据目录,❌ 不改写桌面壳留给无头任务宿主的那根机器级指针。
  if (!userDataDir && !serverMode) {
    writeSharedUserDataPointer(app.getPath('userData'))
  }
  return userDataDir
}

export function configureDesktopRuntimeEnvironment(
  userDataDir: string | undefined,
  tier: string,
  distribution: string,
  log: (message: string) => void,
): void {
  // @@@home-unify - one account home shared by desktop, CLI, and runtime host. The DEFAULT instance's
  if (!process.env.GUGU_HOME) {
    if (userDataDir) {
      process.env.GUGU_HOME = join(app.getPath('userData'), 'gugu-home')
    } else {
      const home =
        tier === 'production'
          ? resolveGuguHome(process.env)
          : join(homedir(), `.gugu${tierSuffix(tier)}`)
      const legacy = join(app.getPath('userData'), 'gugu-home')
      if (legacy !== home && existsSync(legacy) && !existsSync(home)) {
        mkdirSync(dirname(home), { recursive: true })
        renameSync(legacy, home)
      }
      process.env.GUGU_HOME = home
    }
  }
  // @@@tmux-socket-isolation - Gugu must not share tmux's default socket with a user's own Homebrew tmux
  if (!process.env.GUGU_TMUX_SOCKET_LABEL) {
    process.env.GUGU_TMUX_SOCKET_LABEL = `gugu${tierSuffix(tier)}`
  }
  // @@@spawn-tmux-bin - Prefer the self-contained tmux built by build:tmux in both packaged
  // and source-launched app instances. Source-launched Electron does not inherit the user's
  // login PATH, so relying on a bare `tmux` silently disables the setting on macOS/Windows.
  // 与上面的套接字一样在模块加载时就定:每个问 tmux 的人(开机清扫、收残、接回)读到的都是同一个 tmux(#6992)。
  if (!process.env.GUGU_TMUX_BIN) {
    const bundledTmux = process.platform === 'win32'
      ? join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'psmux-bundle', 'tmux.exe')
      : join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'tmux-bundle', 'tmux')
    if (existsSync(bundledTmux)) {
      process.env.GUGU_TMUX_BIN = bundledTmux
      log(`[tmux] using bundled tmux: ${bundledTmux}`)
    }
  }
  // @@@tier-device-id (#523) - surface the build-time tier to core so deviceRuntime.resolveTier can fold
  // it into the device_id; prod + beta on one machine then register as distinct devices. Default is
  // 'production' (see vite define), which resolveTier maps to the legacy device_id hash.
  if (!process.env.GUGU_TIER) {
    process.env.GUGU_TIER = tier
  }
  // @@@fleet-version (#663) - surface the running build's version to core the same way as GUGU_TIER:
  // syncDeviceHeartbeat folds it into gugu_devices.capabilities.app_version so per-device build is
  // queryable (devices pane + #966 DDL-window judgement). Additional-account hosts inherit via
  // their {...process.env} spread. Unconditional (no `if (!...)` knob like GUGU_TIER): the reported
  // version is ground truth of the running binary — a stray shell var must not spoof the fleet inventory.
  process.env.GUGU_APP_VERSION = app.getVersion()
  process.env.GUGU_BUILD_DISTRIBUTION = distribution
}
