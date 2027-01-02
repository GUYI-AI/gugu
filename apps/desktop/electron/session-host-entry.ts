// @@@task-web-host 方案 B — 会话页的无头宿主:没有 Electron 窗口,浏览器里的会话页经 WebSocket 连进来。
//
// ⚠️ 这个文件住在**宿主树**(与 main.ts 同级),❌ 不在 electron/session/ 下:它是网页形态的宿主,
// 要 import 宿主侧模块(身份供给);而会话页树 ❌ 不许 import 宿主模块(理由=
// 模块级状态会被复制一份)。方向只有一个:宿主 import 引擎,与 main.ts 同。
//
// 进程形态:用 Electron 二进制当 node 起(ELECTRON_RUN_AS_NODE=1),所以 runAsNode fuse 承重。
// 开机顺序(先把 require('electron') 钉到替身、宿主模块一律动态 import)在 session/headless/session-host-boot.ts;
// 这里只交进宿主侧接线,每一步都要 **动态** import(替身装好之前不许碰 electron)。
// @@@device-kind (shared/device-kind.ts) - This process is the desktop. Declared before any host module loads, which is why the
// host boot is imported dynamically below (build-electron-app.mts checks the built task-host.js for this order).
process.env.GUGU_DEVICE_KIND = 'desktop'
// As in window-entry.ts: never the one of whatever started this process.
delete process.env.GUGU_MACHINE_HOME
delete process.env.GUGU_CLAUDE_HOME
delete process.env.GUGU_CLAUDE_HOME_ERROR
delete process.env.GUGU_TOOLS_HOME

// 用 stderr 不用 log:log 是在开机途中动态 import 的,挂在它上面会让整个启动窗口没有保护。
const stderr = (line: string): void => void process.stderr.write(`${line}\n`)

// @@@unhandled-error-event (#4942) — 无头宿主的顶层保护。
//
// 这个进程**真的这么死过**:一次 teardown 期的 EPIPE 走到没人订阅的 'error' 上,node 把它抛成未捕获
// 异常,整个宿主连同它承载的所有任务会话一起没了,而日志里一个字都没有 —— 浏览器那边只看到「会话页
// 宿主未连接」,查了两轮才找到是宿主自己死了、不是隧道断了(#4935 验收现场)。根因按类修在进程层
// (#4942),这里是最后一道网:该死照旧死,但**死之前必须留下一句话**。
//
// 与咕咕壳 main.ts 的那一对保持同一口径:未捕获异常退出码 1,未处理拒绝只记一行、不退出(未必致命)。
process.on('uncaughtException', (error: unknown) => {
  stderr(
    `[session-host] 未捕获异常 — 宿主退出: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  )
  process.exit(1)
})
process.on('unhandledRejection', (reason: unknown) => {
  stderr(
    `[session-host] 未处理的 Promise 拒绝: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`,
  )
})

void import('./sessionpage/host-api/host-boot').then(({ startHeadlessSessionHost }) => startHeadlessSessionHost({
  installEgress: async () => {
    // Before anything reaches the network (the shim is in place, so the egress module may import electron).
    const { HostLocaleStore, environmentLanguages, installHostLocaleStore } = await import('./foundation/host-locale-store')
    installHostLocaleStore(new HostLocaleStore(environmentLanguages))
    const { installHostEgress } = await import('./egress/install')
    installHostEgress()
  },
  wireAccountDirectoryLock: async () => {
    const [{ setAccountDirectoryLock }, { holdDirectory, releaseDirectory }] = await Promise.all([
      import('./sessionpage/host-api/session-data'), import('./server/server-account-instance-lock')])
    setAccountDirectoryLock(holdDirectory, releaseDirectory)
  },
  // 资源库 → MCP「咕咕提供」lists tools with the host's own listers; hand them in before boot (dynamic: after the hook).
  wireProvidedTools: async () => { (await import('./sessionpage/provided-tools-wiring')).wireProvidedTools() },
  wireAppCloudRealtime: async () => { (await import('./sessionpage/app-cloud-realtime')).wireAppCloudRealtime() },
  // 动态 import:它经 electron/supabase.ts 静态 require('electron'),必须在 Module._load 钩子之后加载。
  wireIdentity: async (hostIpc) => {
    const { wireHeadlessSessionpageIdentity } = await import('./sessionpage/headless-identity')
    return wireHeadlessSessionpageIdentity(hostIpc)
  },
})).catch((error: unknown) => {
  stderr(`[session-host] boot failed — session page backend unavailable: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
  process.exit(1)
})
