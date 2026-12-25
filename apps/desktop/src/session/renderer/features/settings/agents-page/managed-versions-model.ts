import { replica } from '@/lib/replica';
import { AGENT_READINGS } from '@renderer/lib/stores/agent-replicas';
import { rpc, rpcOn } from '@renderer/lib/ipc';
import type { ManagedAgentVersions } from '@shared/core/agents/managed-versions';

// Same selected-device controller as LibraryHost; never redirect a failed remote read to this machine.
const api = (deviceId: string | null) => deviceId ? rpcOn(deviceId).agents : rpc.agents;
export const managedVersions = replica({
  name: 'managed-agent-versions', scope: 'account', tags: [AGENT_READINGS], retry: 0,
  networkMode: 'always',
  read: (_owner, deviceId: string | null, agentId: string) => api(deviceId).getManagedVersions(agentId as never) as Promise<ManagedAgentVersions>,
});

