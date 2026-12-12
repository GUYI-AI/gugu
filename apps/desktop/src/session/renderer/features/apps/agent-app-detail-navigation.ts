import type { AgentAppDetailLink } from '@gugu/core/shared/ui/guguLink';
import type { NavArgs } from '@renderer/lib/layout/navigation-actions';
import { appState } from '@renderer/lib/stores/app-state';
import { currentAppsLocation } from './apps-location';

export function openAgentAppDetail(navigate: (...args: NavArgs<'apps'>) => void, agentId: string, deviceId?: string | null) {
  const agentDetail: AgentAppDetailLink = { kind: 'agent-app-detail', agentId, ...(deviceId ? { deviceId } : {}) };
  const here = currentAppsLocation();
  const location = appState.navigation.currentViewId === 'apps' ? here : { ...here, tab: 'agents' as const, installed: undefined, detail: undefined };
  navigate('apps', { location, agentDetail });
}
