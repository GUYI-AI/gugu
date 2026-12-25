import { CN_BUILD } from '@gugu/core/shared/region';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { resolveAgentExecutable } from '@main/core/sessions/impl/resolve-agent-executable';
import { localDependencyManager } from '@main/core/dependencies/dependency-managers';
import { hostDependencyStore } from '@main/core/dependencies/host-dependency-store';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';

/**
 * 这一家在本机跑**哪一份 CLI** —— 读用户在 Agents 设置里的选择(#5681)。
 *
 * Chat UI 会话的 start / resume(`runtime-process/host.ts`)与模型清单探测(下面)都从这里取,
 * 入参与终端腿(`local-session.ts`)逐项相同。❌ 别在别处另拼一份 `resolveAgentExecutable`
 * 的入参,也❌ 别让 worker 自己探:worker 读不到 selection,只会拿到 PATH 上赢的那份。
 */
export async function resolveLocalAgentCli(providerId: string, launch = false): Promise<string> {
  const executionContext = new LocalExecutionContext();
  try {
    // China build runs only an enumerated copy of Gugu's own, so the copies have to be listed first.
    if ((providerId === 'codex' && launch) || ((providerId === 'codex' || CN_BUILD) && !localDependencyManager.getHostDependency(providerId as never))) {
      await localDependencyManager.probe(providerId as never, { waitForInstallations: true });
    }
    return await resolveAgentExecutable({
      providerId,
      binaryName: getPlugin(providerId).capabilities.hostDependency.binaryNames[0] ?? providerId,
      ctx: executionContext,
      hostDependencyStore,
      cachedStatePath: localDependencyManager.get(providerId as never)?.path,
      installations: localDependencyManager.getHostDependency(providerId as never)?.installations,
    });
  } finally {
    executionContext.dispose();
  }
}
