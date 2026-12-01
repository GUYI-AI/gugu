import { app } from 'electron'
import { existsSync, mkdirSync, renameSync } from 'fs'
import { homedir } from 'os'
import { dirname, join, resolve } from 'path'
import { resolveGuguHome } from '@gugu/core'
import { tierSuffix } from '@gugu/core/shared/ui/guguLink'
import { isDevtoolsLocked } from './devtools-lock'
import type { createLogger } from './lib/logger'
import { pinDesktopPointerMedia } from './linux-pointer-media'
import { getArgValue } from './process-args'
import { enterUserDataDirectory } from './working-directory'

export function configureDesktopUserData(
  serverMode: boolean,
  writeSharedUserDataPointer: (directory: string) => void,
): string | undefined {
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


export function configureDesktopLaunchSwitches(devtoolsLockLogger: Pick<ReturnType<typeof createLogger>, 'warn'>): void {
  // @@@yatu-cdp - opt-in Chrome DevTools Protocol port for Playwright-driven real-UI YATU. Off unless
  // GUGU_DEBUG_PORT is set; must be appended before app is ready.
  // @@@devtools-lock — 锁定态(生产包)下这个口子一律不开:CDP 端口一开,后面那几层守卫全部形同虚设,
  // 任何人都能 attach 上来读页面、执行脚本。非生产 tier 保留原行为,YATU / e2e 照跑。
  if (process.env.GUGU_DEBUG_PORT) {
    if (isDevtoolsLocked()) {
      // ❌ 不静默吞掉一个显式传进来的开关:排障的人会对着一个「设了却没生效」的端口白查半天。
      devtoolsLockLogger.warn(
        { port: process.env.GUGU_DEBUG_PORT },
        '装机包忽略 GUGU_DEBUG_PORT:CDP 端口在锁定态下一律不开',
      )
    } else {
      app.commandLine.appendSwitch('remote-debugging-port', process.env.GUGU_DEBUG_PORT)
    }
  }
  // #7199 语音笔记的实测 / e2e:用一段录音冒充麦克风(不碰这台电脑的真麦克风、不弹系统授权框)。只在开发包里认
  // (装机包不论哪一档都不认,与 voice-notes.ts 的授权判定同一道)。开关同样要在 app ready 前追加。
  if (process.env.GUGU_FAKE_MICROPHONE_FILE?.trim() && !app.isPackaged) {
    app.commandLine.appendSwitch('use-fake-device-for-media-stream')
    app.commandLine.appendSwitch('use-file-for-fake-audio-capture', process.env.GUGU_FAKE_MICROPHONE_FILE.trim())
    // 音频服务的沙箱不让它读那个文件(「Failed to read … as input」,读出来全是静音)。
    app.commandLine.appendSwitch('disable-features', 'AudioServiceSandbox')
  }
  // @@@5637 Linux 桌面钉死「有鼠标、能 hover」:Chromium 在 VNC / 无 xinput 鼠标的 X11 桌面上会把指针判成
  // pointer:none,Tailwind 的整块 hover 样式随之失效(置顶 / 归档等 hover 浮出按钮全灭)。command-line
  // 开关必须在 app ready 前追加,所以与上面的 CDP 端口放在一起。细节与真机读数见 linux-pointer-media.ts。
  pinDesktopPointerMedia(app.commandLine)
  // @@@no-renderer-ax — 平台无障碍客户端(窗口管理、启动器、划词、输入法)读一次窗口,Chromium 就为网页打开无障碍树且不再关,
  // 之后每个运行中的动画每帧多一次样式重算和树序列化,空闲的窗口一直发热。这个开关挡住平台客户端打开渲染进程的无障碍树;
  // 代价是 VoiceOver 读不到网页内容,这是有意的取舍。
  app.commandLine.appendSwitch('disable-renderer-accessibility')
}
