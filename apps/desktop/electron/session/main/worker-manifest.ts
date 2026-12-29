import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export { desktopWorkerPath, startDesktopWorker } from '../../foundation/desktop-worker';

/**
 * 随应用一起构建的 ACP 桥(`acp.bridge = { kind: 'app-runtime', file }`,例如 codex 的
 * `codex-app-server-acp.mjs`)在盘上的入口:dist-electron/runtime/,与主进程和 worker 平铺在同一层的下一级。
 *
 * 只由宿主的桥解析(`core/agents/acp-bridge`)调用,结果随 `AgentRunContext.acpAdapterEntry` 递给
 * 会话、模型目录探针与登录三条路 —— 三条路同一个值,#5050 那种「探测与会话两个 adapter」在结构上不再可能。
 * (从前靠 `GUGU_CODEX_APP_SERVER_ACP_ENTRY` 这个进程级环境变量在两处各登记一次,#6394 起删掉。)
 */
export function appRuntimeEntryPath(file: string): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'runtime', file);
}

/**
 * 咕咕 MCP 的 stdio ⇄ HTTP 中继(`runtime/gugu-mcp-stdio-relay.mjs`,#6335)的入口 —— 与上面那座桥同一个落点
 * (dist-electron/runtime/,由 vite.config.mts 的 `gugu-bundle-local-harness-adapters` 用 esbuild 打成单文件)。
 * 消费者是 Antigravity 终端腿的物化器:它把「用哪个程序跑中继」写进托管的全局 `mcp_config.json`
 * (理由见中继抬头),所以这个值必须是**应用级**事实,与会话无关。
 */

export function guguMcpStdioRelayEntryPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'runtime', 'gugu-mcp-stdio-relay.mjs');
}
