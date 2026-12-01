/**
 * ACP 适配器(桥)入口的**唯一**解析点,和每一家适配器读数的属主(#6394)。
 *
 * 每家插件只在 `acp.bridge` 里声明适配器从哪来(见 session-core 的 `AcpBridgeSource`),这里把声明解析成
 * 盘上的入口,放进 `AgentRunContext.acpAdapterEntry`;会话(worker)、模型目录探针、ACP 登录都从那一格
 * 取同一个值,插件的 `buildSpawn` 只读 `ctx.adapterEntry`。从前是三种写法三个属主(插件里
 * `require.resolve`、宿主写进程级 env、再加 claude 的配对),#5050 那种「探测与会话两个 adapter」就是这么来的。
 *
 * 声明了 `compat` 的家,适配器是 agent 的一部分:agent 管理探到这一家 CLI 的版本(装、升级、用户自己换了
 * 版本)就调 `ensureHostAdapter` 把配对的那一版备好,读数(`hostAdapterStatus`)并进这一家的安装状态。
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { app } from 'electron';
import type { AgentRunContext } from '@gugu/session-core/agents/agent-run-context';
import type { AcpBridgeSource } from '@gugu/session-core/agents/plugins';
import type { AgentProgramRole } from '@gugu/session-core/deps/runtime';
import { clearAdapterStatus, reportAdapterStatus } from './adapter-status';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { appRuntimeEntryPath } from '@main/worker-manifest';
import { ensurePairedAdapter, resolvePairedAdapterEntry, type BridgeWait, type PairedAdapterSpec } from './paired-adapter';
import { resolveAcpBridgeEntry, type BridgeResolveDeps } from './resolve-bridge';
import { adapterCacheDir, realPairedAdapterDeps } from './paired-adapter-deps';

export type { BridgeWait } from './paired-adapter';

// 适配器读数在 `adapter-status.ts`(不碰 electron,payload builder 也读它)。
export { hostAdapterStatus, onHostAdapterStatusChanged, withAdapterStatus } from './adapter-status';

/** 声明了配对的家才有;`null` = 这一家的适配器不跟 CLI 走(或没有适配器)。 */
function pairedSpecOf(providerId: string, bridge = getPlugin(providerId).behavior.acp?.bridge): PairedAdapterSpec | null {
  if (bridge?.kind !== 'package' || bridge.compat === undefined) return null;
  const hostDep = getPlugin(providerId).capabilities.hostDependency;
  // 版本按聊天腿那个程序读(带伴随程序的家,聊天腿可能是伴随程序)。
  const program = hostDep.companions?.find((companion) => companion.legs.includes('acp'))?.dependency ?? hostDep;
  return {
    providerId,
    cell: bridge.compat,
    entry: bridge.entry,
    ...(bridge.alias ? { bundledAlias: bridge.alias } : {}),
    ...(program.versionLine ? { versionLine: program.versionLine } : {}),
  };
}

/**
 * agent 管理探到这一家聊天腿 CLI 的版本(`null` = 没有可用的那一份)。配对的那一版不在本机就在后台下,
 * 读数经 `onHostAdapterStatusChanged` 报出。没声明配对的家什么都不做。
 */
export function ensureHostAdapter(providerId: string, cliVersion: string | null): void {
  let spec: PairedAdapterSpec | null;
  try {
    spec = pairedSpecOf(providerId);
  } catch {
    return; // 未知的家:没有插件就没有适配器
  }
  if (!spec) return;
  if (!cliVersion) {
    clearAdapterStatus(providerId);
    return;
  }
  ensurePairedAdapter({
    spec,
    cliVersion,
    env: process.env as Record<string, string>,
    cacheDir: adapterCacheDir(),
    deps: realPairedAdapterDeps,
    report: (status) => reportAdapterStatus(providerId, status),
  });
}

// ── 入口解析 ────────────────────────────────────────────────────────────────────

const realDeps = (providerId: string): BridgeResolveDeps => ({
  resolveBundled: (specifier) => createRequire(join(app.getAppPath(), 'package.json')).resolve(specifier),
  appRuntimeEntry: appRuntimeEntryPath,
  pair: (bridge, cliPath, env, wait) => resolvePairedAdapterEntry({
    spec: pairedSpecOf(providerId, bridge)!,
    cliPath,
    env,
    cacheDir: adapterCacheDir(),
    deps: realPairedAdapterDeps,
    report: (status) => reportAdapterStatus(providerId, status),
    ...(wait ? { wait } : {}),
  }),
});

/**
 * 这一家、这条腿该起哪个适配器;`undefined` = 这一家没有适配器(CLI 自己讲 ACP)或这条腿不起适配器(终端腿)。
 * 所有配对调用都等所需版本;`wait` 只由真会话启动传,用于显示下载进度(见 `BridgeWait`)。
 */
export async function resolveHostAcpAdapterEntry(
  providerId: string,
  role: AgentProgramRole,
  cli: AgentRunContext['cli'],
  env: Record<string, string>,
  wait?: BridgeWait
): Promise<string | undefined> {
  if (role !== 'acp' && role !== 'primary') return undefined;
  let bridge: AcpBridgeSource | undefined;
  try {
    bridge = getPlugin(providerId).behavior.acp?.bridge;
  } catch {
    return undefined; // 未知的家:没有插件就没有桥,由调用方各自的「未知 provider」路径去报
  }
  if (!bridge) return undefined;
  return resolveAcpBridgeEntry(bridge, { providerId, role, cli, env, ...(wait ? { wait } : {}) }, realDeps(providerId));
}

/** Version of the selected executable used by a version-paired adapter. Missing stays unknown. */
export async function resolveHostAcpCliVersion(providerId: string, cli: AgentRunContext['cli'], env: Record<string, string>): Promise<string | undefined> {
  const spec = pairedSpecOf(providerId);
  if (cli.kind !== 'resolved' || !spec) return undefined;
  return await realPairedAdapterDeps.probeCliVersion(cli.path, env, spec.versionLine).catch(() => undefined) ?? undefined;
}
