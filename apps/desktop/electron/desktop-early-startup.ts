import { join } from 'node:path'
import { app, protocol } from 'electron'
import { setCoreLoggerFactory } from '@gugu/core'
import { EXTENSION_SCHEME } from '../src/session/shared/extensions/scheme'
import { previewSchemePrivilege } from '../src/session/shared/preview/preview-url'
import { runLegacyDesktopMigrations } from './desktop-startup-maintenance'
import { createLogger, initLogging, installConsoleBridge } from './lib/logger'

export function installDesktopSchemePrivileges(): void {
  // 注册必须在 app ready 之前;'gugu' scheme 已被 deeplink 占用,故渲染层用 'gugu-app'。
  // @@@2374-ext-scheme — 扩展包走 gugu-ext://<extensionId>/,与渲染层同理由(file:// 拒载 module
  // script),另加一条:每个扩展拿到**各自独立的 secure origin**,存储彼此隔离、CSP 可按扩展钉死。
  // 与 gugu-app 一起在此注册,因为 registerSchemesAsPrivileged 必须早于 app ready;协议的 handler
  // 在会话页模块 boot 时装(extension-protocol.ts),那里才知道扩展装在哪。
  // ❌ corsEnabled:扩展跨源取数由主进程按 manifest 白名单逐条授权(extension-network-policy.ts),
  // 不给这个 scheme 开全局 CORS 通行。
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'gugu-app',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        codeCache: true
      }
    },
    {
      scheme: EXTENSION_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true
      }
    },
    // @@@6156-preview-scheme — 网页预览的文件供给。与上面两个同理由在此注册(必须早于 app
    // ready);handler 在会话页模块 boot 时装(files/preview-protocol.ts),那里才拿得到工作区。
    // 每次打开预览发一个新 id 当 host,于是两份预览各自一个 secure origin、存储互不相见。
    // The scheme is CORS-enabled, and each kind of response decides whom it lets read it: a sha address (this machine's
    // bytes) only the renderer's own origin; a previewed page's files, the page itself (preview-protocol.ts).
    previewSchemePrivilege()
  ])
}

export function initializeDesktopLogging(): string {
  // @@@logging (#2382) - 日志要尽早起来,但必须在 userData 定好之后(日志文件就落在 userData/logs 里)。
  // installConsoleBridge:存量 console.* 立刻进文件(逐个改成结构化调用是增量的事)。
  // 未捕获异常/未处理拒绝在这之前是彻底静默的 —— 打包后连崩在哪都不知道。
  const logDir = join(app.getPath('userData'), 'logs')
  initLogging({
    dir: logDir,
    // 生产/开发由 app.isPackaged 判(打包后 NODE_ENV 是 undefined,靠它会把生产当成 dev)
    level: app.isPackaged ? 'info' : 'debug',
    stdout: !app.isPackaged || process.env.GUGU_LOG_STDOUT === '1',
  })
  installConsoleBridge()
  // core 是 transport-agnostic 的(同一份代码也跑在 cloud worker / 脚本里),所以它只认接口;
  // 主进程在这里把 pino 塞进去,core 的日志就和主进程同流、同脱敏、同落盘。
  setCoreLoggerFactory((scope) => createLogger(`core/${scope}`))
  return logDir
}

export function installDesktopChildProcessLogging(
  processGoneLogger: Pick<ReturnType<typeof createLogger>, 'warn'>,
  isQuitting: () => boolean,
): void {
  // GPU / 网络 / 工具进程异常退出:Chromium 自己会重启它们,但不记下来就没有证据 ——
  // 2026-10-14 小鸟变成「坏画布」白块时,无从判断 GPU 那一侧当时出过什么事。正常收掉的、退出途中被收掉的不记。
  app.on('child-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || isQuitting()) return
    processGoneLogger.warn(
      { type: details.type, reason: details.reason, exitCode: details.exitCode, name: details.name, serviceName: details.serviceName },
      '子进程异常退出',
    )
  })
}

export function requestDesktopStartupLock(serverMode: boolean): boolean {
  const hasSingleInstanceLock = app.requestSingleInstanceLock()
  if (!hasSingleInstanceLock) {
    if (serverMode) {
      process.stderr.write(`[server] 这个数据目录上已经有一个咕咕 server 在跑(${app.getPath('userData')})\n`)
    }
    app.quit()
  }
  if (hasSingleInstanceLock) {
    runLegacyDesktopMigrations()
  }
  return hasSingleInstanceLock
}
