import { useReplica } from '@/lib/replica';
import { agentInstallationStatus } from '@renderer/lib/stores/agent-replicas';
import { rpcOn } from '@renderer/lib/ipc';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import type { AgentAdapterStatus } from '@shared/core/agents/agent-payload';
import { useSessionInputNotice, type SessionInputNotice } from '../session-input-notice';

/**
 * composer 里这一家的适配器还没就绪时说一声:在下(第一轮会等它)、没备好(带重试)、或者用户的 CLI 比
 * 验证过的都新(照样用最新那一版,只是标「未验证」)。读的是 agent 管理报的那一格(`AgentInstallationStatus.adapter`),
 * 和市场详情同一个来源。❌ 不拦发送:未验证也照常用(owner 12-01)。
 */
export function useAdapterNotice(machine: string | null, providerId: string | null | undefined, agentName: string | undefined): void {
  const { translate } = useSessionMessages();
  const statuses = useReplica(agentInstallationStatus, providerId ? [machine] : null);
  const adapter = statuses.state === 'value' ? statuses.value.find((status) => status.id === providerId)?.adapter : undefined;
  const spec = providerId && agentName && adapter ? adapterNotice(adapter, agentName, translate, () => {
    // 重探这一家:探针读到 CLI 版本,agent 管理就再备一次适配器(失败的下载不会被缓存)。
    void rpcOn(machine).agents.probe(providerId as never).catch((error: unknown) => log.error('Adapter retry failed', { error }));
  }) : null;
  useSessionInputNotice(`session-adapter:${machine ?? 'local'}:${providerId ?? 'none'}`, statuses.state === 'value' ? spec : undefined);
}

export function adapterNotice(
  adapter: AgentAdapterStatus,
  name: string,
  translate: ReturnType<typeof useSessionMessages>['translate'],
  retry: () => void,
): SessionInputNotice | null {
  const values = { name, version: adapter.version ? `v${adapter.version}` : '', cli: adapter.cliVersion ? `v${adapter.cliVersion}` : '' };
  switch (adapter.source) {
    case 'downloading':
      return { title: translate('harnessCatalog.adapterDownloading', values), description: translate('harnessCatalog.adapterDownloadingDetail', values), tier: 'info' };
    case 'failed':
      return {
        title: translate('harnessCatalog.adapterFailed', values),
        description: translate('harnessCatalog.adapterFailedDetail', values),
        ...(adapter.error ? { detail: { label: translate('harnessCatalog.causeDetail'), text: adapter.error } } : {}),
        tier: 'error',
        action: { label: translate('harnessCatalog.retry'), onClick: retry },
        diagnostic: adapter.error,
        attempt: adapter.error,
      };
    case 'missing':
      // 预取一开始就会转成 downloading;停在这里只有一种情况:还没轮到它。不打扰。
      return null;
    default:
      return adapter.verified ? null : {
        title: translate('harnessCatalog.adapterUnverified', values),
        description: translate('harnessCatalog.adapterUnverifiedDetail', values),
        tier: 'info',
        priority: -1,
      };
  }
}
