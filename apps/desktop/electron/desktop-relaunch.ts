import { writeFileSync } from 'node:fs'
import { app } from 'electron'
import type { createLogger } from './lib/logger'
import { RELAUNCH_EXIT_WATCHDOG_MS } from '../shared/account-switch'

/** Asked at every tick and by the page until the process has started again, it restarts once; one that failed can be asked again. */
export function createAccountRestart(deps: {
  log: Pick<ReturnType<typeof createLogger>, 'error'>
  serverMode: boolean
  /** A server leaves with the code its supervisor starts it again on. */
  exitForSupervisor: () => void
  terminalsGivenTimeToStop: () => Promise<void>
  relaunch: () => Promise<void>
}): () => void {
  let restarting = false
  const restart = async () => {
    if (deps.serverMode) return deps.exitForSupervisor()
    // The window has taken the other account already: the restart comes either way.
    await deps.terminalsGivenTimeToStop()
    await deps.relaunch()
  }
  return () => {
    if (restarting) return
    restarting = true
    restart().catch((error: unknown) => {
      restarting = false
      deps.log.error({ error: String(error) }, 'Could not start again on the data of the account signed in')
    })
  }
}

let startArgs = (): string[] => process.argv.slice(1)

/** The arguments the app starts again with, when they are not simply those of this start (deep-link-host.ts). */
export function setRelaunchArgs(read: () => string[]): void {
  startArgs = read
}

/** `env`: what the new process starts with instead (undefined: without it). This process keeps its own. */
export function scheduleDesktopRelaunch(relaunchLogger: ReturnType<typeof createLogger>, env: ProcessEnv = {}): Promise<void> {
  // 让当前 IPC 应答先返回。
  // Let the invoke return before exiting. Otherwise the renderer waits on a dead request and the logs cannot distinguish a restart from a crash.
  return new Promise((resolve, reject) => {
    setImmediate(() => {
      try { relaunchDesktop(relaunchLogger, env); resolve() } catch (error) { reject(error) }
    })
  })
}

type ProcessEnv = Record<string, string | undefined>
function setEnv(env: ProcessEnv): void {
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

function relaunchDesktop(relaunchLogger: ReturnType<typeof createLogger>, env: ProcessEnv): void {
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
  else {
    // Electron starts the process that waits for this one to exit inside the call: the environment is taken then.
    const own = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]))
    setEnv(env)
    try { app.relaunch({ args: startArgs() }) } finally { setEnv(own) }
  }
  // before-quit 收尾后经 reallyExit 退出，避开活 PTY 在 Node finalize 里的 pthread_join 卡死。
  app.quit()
  // 限制退出时间，同时让正常退出不被看门狗拖住。
  setTimeout(() => {
    relaunchLogger.error({}, '退出超时:before-quit 未能终结本进程,硬杀自己以保证重启真的发生')
    process.kill(process.pid, 'SIGKILL')
  }, RELAUNCH_EXIT_WATCHDOG_MS).unref()
}
