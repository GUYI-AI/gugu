import type { InstallMethod } from '@gugu/session-core/deps';
import type { DependencyId, HostDependencyManager, InstallOverride } from '@gugu/session-core/deps/runtime';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import type { AgentInstallProgress } from '@gugu/session-core/workspace-server';
import { events } from '@main/lib/events';
import { agentInstallProgressChannel } from '@shared/events/appEvents';
import { clearResolvedPathCache } from '../sessions/impl/resolve-agent-executable';
import { agentUpdateService } from '../dependencies/agent-update-service';
import { getDependencyManager } from '../dependencies/dependency-managers';
import { hostDependencyStore } from '../dependencies/host-dependency-store';
import { markInstallEnded, markInstallStarted, recordInstallProgress } from './install-progress-ledger';
import { clearRuntimeVersionProbeCache } from './session-runtime-compatibility';

/**
 * Installing, updating and cancelling an agent on this machine: the settings page's buttons (through agentsController)
 * and a run that needs its harness first (agent-run-context, ensure-agent-installed) call the same functions here.
 */

/** 正在跑的安装:一台机器上一个 agent 一条。取消要找的就是它。 */
const inFlightInstalls = new Map<string, { controller: AbortController; installed?: ReturnType<HostDependencyManager['install']>; keepSelection?: boolean }>();

function installKey(id: AgentProviderId): string {
  return id;
}

type InstallProgressReport = Omit<AgentInstallProgress, 'providerId'>;
type InstallProgressListener = (progress: AgentInstallProgress) => void;

/**
 * 安装进度的旁听者(#6264 资源库切到别的机器:那台机器上的这份控制器把读数经设备频道推给发起的那台桌面)。
 * 本机渲染层照旧走 `events.emit`;这里只是同一拍多一个收听口,❌ 不另起一条进度流。
 */
const installProgressListeners = new Set<InstallProgressListener>();

function reportInstallProgress(id: AgentProviderId, report: InstallProgressReport): void {
  const progress = { providerId: id, ...report } as AgentInstallProgress;
  recordInstallProgress(progress);
  events.emit(agentInstallProgressChannel, progress);
  for (const listener of installProgressListeners) listener(progress);
}

/** 这一行依赖上有没有咕咕自己装的那一份(mise 托管)。 */
function hasManagedCopy(mgr: HostDependencyManager, dependencyId: string): boolean {
  return !!mgr.getHostDependency(dependencyId as DependencyId)?.installations.some(
    (installation) => installation.provenance.ours && installation.provenance.kind === 'mise',
  );
}

/** 安装成功之后的收尾:记下用户选的装法、把派生缓存清掉。 */
async function finishInstall<T extends { success: boolean }>(
  id: DependencyId,
  method: InstallMethod | undefined,
  registry: string | undefined,
  result: T,
): Promise<T> {
  if (result.success) {
    // Persist the chosen method as an override, or clear to auto when no method was chosen.
    // Do NOT auto-promote the inferred method — that would freeze a heuristic guess.
    const override: InstallOverride | null = method
      ? { kind: 'method', method, ...(registry ? { registry } : {}) }
      : null;
    await hostDependencyStore.setSelection('local', id, override);
    clearResolvedPathCache(id);
    clearRuntimeVersionProbeCache();
    // 安装结束必须等副本列表读到刚保存的选择；普通 agent 探测默认在后台列副本。
    await (await getDependencyManager()).probe(id, { waitForInstallations: true });
  }
  return result;
}

export async function installAgent(
  id: AgentProviderId,
  method?: InstallMethod,
  registry?: string,
  /**
   * 发起方自己的取消(#7199):云端 agent.create 被取消时,这次安装跟着停 —— 以前只有设置页的
   * 「取消安装」按得到它。经 RPC 从界面来的调用传不了 AbortSignal,只认真的 AbortSignal。
   */
  options?: { signal?: AbortSignal; keepSelection?: boolean },
) {
  const mgr = await getDependencyManager();
  const key = installKey(id);
  // 同一台机器上同一个 agent 只允许一次安装在跑(两条命令会往同一个落点写):第二次要的就是正在跑的那一次 ——
  // 窗口关掉再打开,接着看它装完。在更新的时候要装,照旧拒绝。
  const running = inFlightInstalls.get(key);
  if (running?.installed) return running.keepSelection && !options?.keepSelection
    ? finishInstall(id, method, registry, await running.installed) : running.installed;
  if (running) throw new Error('An installation operation is already running.');
  const controller = new AbortController();
  const external = options?.signal instanceof AbortSignal ? options.signal : undefined;
  const forwardAbort = () => controller.abort(external?.reason);
  if (external?.aborted) forwardAbort();
  else external?.addEventListener('abort', forwardAbort, { once: true });
  markInstallStarted(id);
  const installed = mgr.install(id as DependencyId, method, {
    registry,
    signal: controller.signal,
    onProgress: (report) => reportInstallProgress(id, report),
  }).then(async (result) => {
    if (!options?.keepSelection) return finishInstall(id as DependencyId, method, registry, result);
    if (result.success) await mgr.probe(id as DependencyId, { waitForInstallations: true });
    return result;
  }).finally(() => {
    external?.removeEventListener('abort', forwardAbort);
    markInstallEnded(id);
    inFlightInstalls.delete(key);
  });
  inFlightInstalls.set(key, { controller, installed, keepSelection: options?.keepSelection });
  return installed;
}

/** 中止正在跑的那次安装。没有在跑就是 false —— ❌ 不假装成功。 */
export async function cancelAgentInstall(id: AgentProviderId): Promise<boolean> {
  const running = inFlightInstalls.get(installKey(id));
  if (!running) return false;
  running.controller.abort();
  return true;
}

export async function updateAgent(
  id: AgentProviderId,
  method?: InstallMethod,
  registry?: string,
) {
  const mgr = await getDependencyManager();
  const key = installKey(id);
  if (inFlightInstalls.has(key)) throw new Error('An installation operation is already running.');
  const controller = new AbortController();
  inFlightInstalls.set(key, { controller });
  try {
    const dependencyId = id as DependencyId;
    const previous = await hostDependencyStore.getSelection('local', dependencyId);
    // 装的就是面板上报出来的那个新版本 —— 同一份检查缓存、同一个源,❌ 让安装那头自己再挑一个「最新」。
    const version = agentUpdateService.updateTarget(dependencyId, mgr.getHostDependency(dependencyId), registry);
    if (!version) throw new Error(`The latest version of ${id} is not known yet. Check for updates, then try again.`);
    reportInstallProgress(id, { phase: 'starting', elapsedMs: 0 } as InstallProgressReport);
    const result = await mgr.update(dependencyId, method, {
      registry, version, signal: controller.signal,
      onProgress: (report) => reportInstallProgress(id, report),
    });
    if (!result.success || !hasManagedCopy(mgr, dependencyId)) return result;
    return await finishInstall(dependencyId, 'mise', registry ?? previous?.registry, result);
  } finally {
    inFlightInstalls.delete(key);
  }
}
