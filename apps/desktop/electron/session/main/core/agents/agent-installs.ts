import type { InstallMethod } from '@gugu/session-core/deps';
import type { DependencyId, HostDependencyManager } from '@gugu/session-core/deps/runtime';
import type { AgentProviderId } from '@gugu/session-plugins/agents';
import type { AgentInstallProgress } from '@gugu/session-core/workspace-server';
import { events } from '@main/lib/events';
import { agentInstallProgressChannel } from '@shared/events/appEvents';
import { agentUpdateService } from '../dependencies/agent-update-service';
import { getDependencyManager } from '../dependencies/dependency-managers';
import { markInstallEnded, markInstallStarted, recordInstallProgress } from './install-progress-ledger';

/**
 * Installing, updating and cancelling an agent on this machine: the settings page's buttons (through agentsController)
 * and a run that needs its harness first (agent-run-context, ensure-agent-installed) call the same functions here.
 *
 * @@@selection-is-the-persons - which copy runs is written by one call only, `setUsedInstallation` (the person picking
 * it). Installing, updating and uninstalling change what is on disk and leave that choice alone. With nothing chosen,
 * Gugu's copy is first on PATH and takes over by itself; a chosen command or path keeps running.
 */

/** 正在跑的安装:一台机器上一个 agent 一条。取消要找的就是它。 */
const inFlightInstalls = new Map<string, { controller: AbortController; installed?: ReturnType<HostDependencyManager['install']> }>();

function installKey(id: AgentProviderId): string {
  return id;
}

type InstallProgressReport = Omit<AgentInstallProgress, 'providerId'>;

function reportInstallProgress(id: AgentProviderId, report: InstallProgressReport): void {
  const progress = { providerId: id, ...report } as AgentInstallProgress;
  recordInstallProgress(progress);
  events.emit(agentInstallProgressChannel, progress);
}

export async function installAgent(
  id: AgentProviderId,
  method?: InstallMethod,
  registry?: string,
  /**
   * 发起方自己的取消(#7199):云端 agent.create 被取消时,这次安装跟着停 —— 以前只有设置页的
   * 「取消安装」按得到它。经 RPC 从界面来的调用传不了 AbortSignal,只认真的 AbortSignal。
   */
  options?: { signal?: AbortSignal },
) {
  const mgr = await getDependencyManager();
  const key = installKey(id);
  // 同一台机器上同一个 agent 只允许一次安装在跑(两条命令会往同一个落点写):第二次要的就是正在跑的那一次 ——
  // 窗口关掉再打开,接着看它装完。在更新的时候要装,照旧拒绝。
  const running = inFlightInstalls.get(key);
  if (running?.installed) return running.installed;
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
  }).finally(() => {
    external?.removeEventListener('abort', forwardAbort);
    markInstallEnded(id);
    inFlightInstalls.delete(key);
  });
  inFlightInstalls.set(key, { controller, installed });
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
    // 装的就是面板上报出来的那个新版本 —— 同一份检查缓存、同一个源,❌ 让安装那头自己再挑一个「最新」。
    const version = agentUpdateService.updateTarget(dependencyId, mgr.getHostDependency(dependencyId), registry);
    if (!version) throw new Error(`The latest version of ${id} is not known yet. Check for updates, then try again.`);
    reportInstallProgress(id, { phase: 'starting', elapsedMs: 0 } as InstallProgressReport);
    return await mgr.update(dependencyId, method, {
      registry, version, signal: controller.signal,
      onProgress: (report) => reportInstallProgress(id, report),
    });
  } finally {
    inFlightInstalls.delete(key);
  }
}
