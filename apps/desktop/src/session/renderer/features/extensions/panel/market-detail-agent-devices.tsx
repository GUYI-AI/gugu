import { observer } from 'mobx-react-lite';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { SUBSCRIPTIONS } from '@renderer/features/settings/subscriptions/subscription-queries';
import { managementAgent, refreshAgentReadings } from '@renderer/lib/stores/agent-replicas';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { marketAgentInstallPlan, type MarketAgentInstallPlan } from './market-agent-install-plan';
import { MarketDevicePicker, useMarketDevicePicker } from './market-detail-devices';
import { agentVersionFact } from './agent-version-fact';
import { refreshTag } from '@/lib/replica';

export const MarketAgentDevices = observer(function MarketAgentDevices({ agentId }: { agentId: string }) {
  const { translate } = useSessionMessages();
  const picker = useMarketDevicePicker<AgentPayload | null, MarketAgentInstallPlan>({
    itemKey: `agent:${agentId}`,
    read: ({ device }) => managementAgent.fetch(device.id, agentId),
    describe: (agent) => {
      if (!agent) return { state: 'blocked', detail: translate('marketDetail.deviceUnavailable') };
      if (!agent.reading) return { state: 'blocked', detail: translate('extensions.tileNeedsApp') };
      const installed = agent.reading !== 'not-detected';
      // 和详情页「版本」那一格同一种写法:有配对适配器的家带上「· 适配器 vY(来源)」。
      const hint = agent.version ? agentVersionFact(agent.version, agent.adapter ?? null, translate) : undefined;
      const plan = marketAgentInstallPlan(agent);
      if (plan) return { state: 'available', plan, detail: installed ? translate('marketDetail.deviceUpdate') : '', hint };
      if (installed) return { state: 'current', detail: translate('marketDetail.deviceInstalled'), hint };
      return { state: 'blocked', detail: translate('marketDetail.deviceIncompatible'), hint: translate('agentsPage.installYourselfHint') };
    },
    install: async ({ host }, plan) => {
      const result = await host.agents[plan.kind](agentId, plan.method, plan.registry) as { success: boolean; error?: unknown } | null;
      if (!result?.success) throw new Error('Agent installation failed', { cause: result?.error });
      return true;
    },
    refresh: async ({ device }) => {
      await refreshAgentReadings(device.id);
      void refreshTag(SUBSCRIPTIONS, device.id, agentId);
    },
  });
  return <MarketDevicePicker {...picker} />;
});
