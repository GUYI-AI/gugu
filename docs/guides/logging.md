# 日志(主进程)

结构化日志基座在 `apps/desktop/electron/foundation/lib/logger.ts`。主进程统一写盘，保留两种 pino JSON 行格式，排障时可按各自的时间戳合并查看。

## 用法

```ts
import { createLogger } from './lib/logger'
const log = createLogger('acp-host')          // scope = 排障时的过滤键

log.info({ key, reason, idleSec: 12 }, '回收 ACP 会话')   // ✅ 量放字段,消息只留人话
log.warn({ err: e.message }, '回收时停止会话失败')
```

❌ 别写 `log.info('回收会话:', key)` —— pino 的第二个参数不是 printf 的补位,会被丢掉。

## 在哪看

- 桌面壳写 `<userData>/logs/gugu-main.log`，会话宿主写同目录的 `gugu-task.log`。无窗会话宿主默认只写 `gugu-task.log`。
- 两份日志都按 5 MiB 轮转，各保留 5 份历史和 1 份当前文件，每种日志在每个账号目录占用约 30 MiB。登录后写入 `logs/users/<ownerUserId>/`，退出账号后切回 `logs/`。文件里的切换记录可用来接续查看。
- 终端:dev 下同时打人话(`12:34:56 INFO [scope] 消息 {字段}`);生产要开加 `GUGU_LOG_STDOUT=1`。
- 级别:`GUGU_LOG_LEVEL=debug|info|warn|error`(dev 默认 debug,生产默认 info)。
- 目录改位置:`GUGU_LOG_DIR=/some/dir`(单测和脚本用这个,logger 本身不认识 electron)。

过滤:

```bash
jq -c 'select(.scope | startswith("sessionpage"))' ~/Library/Application\ Support/gugu/logs/gugu-main.log
jq -c 'select(.level >= 40)' gugu-main.log            # warn 及以上
pnpm exec pino-pretty < gugu-main.log                 # 人话查看历史文件
```

## renderer 侧

```ts
import { rendererLogger } from '@/lib/log'
const log = rendererLogger('chat/input')      // 落盘时 scope = renderer/chat/input
log.warn({ chatId }, '发送失败')
```

经 IPC `log:write` 回传主进程,和主进程日志同一份文件、同一套脱敏。web 目标(无 `electronAPI`)退化打 console。
回传是 fire-and-forget —— 日志失败绝不影响 UI。

渲染层的未捕获错误/`unhandledrejection`/`console.error` 自动回传(scope `renderer/error-ring`,每 10s 限 20 条)。
挂钩在 `lib/errorCaptureBootstrap.ts`,必须是 `main.tsx` 的**第一个 import**:ES 模块先把整张导入图求值完
才执行函数体,晚一步就盖不住「启动期模块求值就抛」——而那正是最要命的一类(白屏)。实测缺 `VITE_SUPABASE_*`
时,以前是白屏 + 零证据,现在日志里有确切原因。**❌ 别把它改成函数调用、也别往下挪。**

## 三条硬纪律

1. **落盘前脱敏**。两份日志都打码密钥文本。命中密钥键名的字段会整值打码，数字计数只按 `*tokens`、`*Tokens`、`*_tokens`、`*_count` 和 `*Count` 放行，例如 `inputTokens`。包含密码、密钥、PIN 或 OTP 的键始终打码。`gugu-task.log` 还打码 IP、邮箱和用户目录等信息。
2. **日志不许把 app 弄崩**。目录建不出来 → 退化成只打 stdout 并说明原因;循环引用 → `«circular»`;
   超深嵌套 → `«too-deep»`(否则在 pino 的 hook 里爆栈,而那处没有 try = 一条日志打挂调用方);
   写 stdout 用 `writeSync(1)`,❌ 不走 `process.stdout.write`(宿主/测试框架会替换它,在自定义流里回调它会死锁 —— 实测在 vitest 下整个用例挂住)。
3. **保留启动阶段的日志**。模块加载时就可能调用 `createLogger`。
   [主进程入口](../../apps/desktop/electron/main.ts) 确认 userData 后才取得日志目录并调用 `initLogging`。
   [日志写入端](../../apps/desktop/electron/foundation/lib/logger.ts) 在目录就绪前最多缓存 256 KiB，就绪后补写。
   排查启动失败时要同时检查这两个阶段。

文件就绪后，每行通过同步 `writeSync(fd)` 追加。会使文件超限的行写入轮转后的新文件，单行超限时保留该行完整。退出时已经写入的内容由操作系统管理。

## 存量 `console.*`

启动时 `installConsoleBridge()` 将 `console.*` 接入 `console` 作用域。需要结构化字段时，参考
[设备会话桥](../../apps/desktop/electron/device-sessionpage-bridge.ts) 的 `createLogger(scope)` 用法。
迁移多参数调用要逐项保留上下文，直接将 `console.error('x:', a, b)` 换个函数名会丢参数。

## core 侧

`packages/core` 不认识 electron,用注入式:`coreLogger('agent/deviceCommandRuntime')` 取,主进程启动时
`setCoreLoggerFactory((scope) => createLogger(\`core/${scope}\`))` 注入真实现;没注入(单测/脚本)退化打 console。

## 打包与反馈

根 [package.json](../../package.json) 声明 Electron 和 pino 版本。旧版 Electron 28
随附的 Node 曾缺少 pino 10 加载时需要的 `tracingChannel`。升级时应针对当前打包产物
验证启动，Linux 可参考 [AppImage 启动检查](../../scripts/appimage-boot-smoke.sh)。

[反馈包](../../apps/desktop/electron/lib/feedback-bundle.ts) 收集诊断上下文并按大小预算裁剪日志。
排查没有回复的会话时，按会话标识对照主进程与会话宿主日志，核实实际接纳和输出情况。
