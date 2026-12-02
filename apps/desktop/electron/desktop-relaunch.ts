import { app } from 'electron'
import type { createLogger } from './lib/logger'

/** 应用重启时,等 before-quit 走完的上限。三段停机各 5s,留一倍余量后硬杀。 */
const RELAUNCH_EXIT_WATCHDOG_MS = 12_000

export function scheduleDesktopRelaunch(relaunchLogger: ReturnType<typeof createLogger>): void {
  // 先让这次 invoke 正常返回再退 —— 否则渲染层那个 await 挂在一个永远不会回的调用上,
  // 日志里只会看到一次无声中断,分不清是重启还是崩了。
  setImmediate(() => {
    // dev 下 vite-plugin-electron 拥有这个进程:Electron 一退,dev server 就跟着收摊,
    // relaunch 起来的新进程会撞上 ERR_CONNECTION_REFUSED。这里不因此改成「dev 不重启」——
    // 那会让开发态走一条产品态永远不走的路径,bug 只在打包后现形。响亮说清楚,让人重跑 pnpm dev。
    if (process.env.VITE_DEV_SERVER_URL) {
      relaunchLogger.warn(
        {},
        'dev 模式:重启应用时 vite dev server 会随本进程一起结束,' +
          '新窗口连不上 —— 这是 dev 独有的,打包产物正常。重新 `pnpm dev` 即可。',
      )
    }
    relaunchLogger.info({}, 'relaunching')
    app.relaunch()
    // ❌ 不用 app.exit():它强制退出、**跳过 before-quit**,于是既错过了优雅停机,又把退出
    //    交给 Node 的正常销毁流程 —— 有活 PTY 时会永久卡死在 pty.node 的线程 join 上
    //    (实测栈:FreeEnvironment → uv_run → ThreadSafeFinalize(pty.node) → pthread_join)。
    //    进程退不掉,relaunch 的新进程也就永远不会 spawn,用户对着一个再也不回来的窗口等。
    //    app.quit() 走 before-quit:三段停机各 5s 超时,末尾 reallyExit 硬退、不进 finalize。
    app.quit()
    // 看门狗:即便 before-quit 那条路也没能让进程走掉,重启也必须真的发生
    // (product spec)。unref 让它自己永不拖住一次正常退出。
    const watchdog = setTimeout(() => {
      relaunchLogger.error({}, '退出超时:before-quit 未能终结本进程,硬杀自己以保证重启真的发生')
      process.kill(process.pid, 'SIGKILL')
    }, RELAUNCH_EXIT_WATCHDOG_MS)
    watchdog.unref()
  })
}
