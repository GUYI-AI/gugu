import { writeFileSync } from 'node:fs'
import { app } from 'electron'
import type { createLogger } from './lib/logger'

/** 重启时等进程退出的上限。 */
const RELAUNCH_EXIT_WATCHDOG_MS = 12_000

export function scheduleDesktopRelaunch(relaunchLogger: ReturnType<typeof createLogger>): void {
  // 让当前 IPC 应答先返回。
  // Let the invoke return before exiting. Otherwise the renderer waits on a dead request and the logs cannot distinguish a restart from a crash.
  setImmediate(() => {
    // Vite exits with this process, so an app.relaunch() in dev opens a window that cannot connect. dev-app.sh passes a
    // file to ask for a new run instead: the first sign-in of every account relaunches into its own data directory.
    const devRelaunchFile = process.env.VITE_DEV_SERVER_URL ? process.env.GUGU_DEV_RELAUNCH_FILE : undefined
    if (process.env.VITE_DEV_SERVER_URL && !devRelaunchFile) {
      relaunchLogger.warn(
        {},
        'dev 模式:重启应用时 vite dev server 会随本进程一起结束,' +
          '新窗口连不上 —— 这是 dev 独有的,打包产物正常。用 scripts/dev/dev-app.sh 启动会自动重开;直接 `pnpm dev` 的请重新执行一次。',
      )
    }
    relaunchLogger.info({}, 'relaunching')
    if (devRelaunchFile) writeFileSync(devRelaunchFile, '')
    else app.relaunch()
    // before-quit 收尾后经 reallyExit 退出，避开活 PTY 在 Node finalize 里的 pthread_join 卡死。
    app.quit()
    // 限制退出时间，同时让正常退出不被看门狗拖住。
    setTimeout(() => {
      relaunchLogger.error({}, '退出超时:before-quit 未能终结本进程,硬杀自己以保证重启真的发生')
      process.kill(process.pid, 'SIGKILL')
    }, RELAUNCH_EXIT_WATCHDOG_MS).unref()
  })
}
