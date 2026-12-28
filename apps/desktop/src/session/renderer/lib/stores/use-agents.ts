import { useReplica, type Reading } from '@/lib/replica';
import type { AgentPayload, OfferedAgent } from '@shared/core/agents/agent-payload';
import { useHostMachine, useHostReplica } from './host-replica';
import { agentMetadata, agentsMetadata, managementAgent, managementAgents, offeredAgents } from './agent-replicas';

/**
 * The agents offered for new tasks on the host's machine (name, description, capabilities).
 * #6264 会话 / 新建框在别的机器上:名单与装没装都是那台机器的(一套工作台,同一个控制器)。
 */
export function useAgents(): Reading<AgentPayload[]> {
  return useHostReplica(agentsMetadata, []);
}

/** Who they are, before their CLIs are looked for; read on this computer only. */
export function useOfferedAgents(): Reading<OfferedAgent[]> {
  return useReplica(offeredAgents, useHostMachine().machine === null ? [null] : null);
}

/**
 * 资源库 →「智能体」那张列表 —— 与 composer 同一份上架名单（#6099）。
 * #6264 资源库选了别的机器时,问的是那台机器(见 features/library/library-host.ts);离线时不问,手上有上次的就照旧画。
 */
export function useManagementAgents(): Reading<AgentPayload[]> {
  return useHostReplica(managementAgents, []);
}

/** One agent's metadata on this computer; no id reads nothing. */
export function useAgent(id: string | null | undefined): Reading<AgentPayload | null> {
  return useReplica(agentMetadata, id ? [null, id] : null);
}

/** Until its own answer lands, the library list's row stands in (the detail opens at once). */
export function useManagementAgent(id: string) {
  const { machine, online } = useHostMachine();
  const detail = useReplica(managementAgent, [machine, id], { read: online });
  const list = useReplica(managementAgents, [machine], { read: false });
  const row = list.state === 'value' ? list.value.find((agent) => agent.id === id) : undefined;
  const reading: Reading<AgentPayload | null> = detail.state !== 'value' && row
    ? { state: 'value', value: row, stale: true, error: detail.state === 'error' ? detail.error : null, retry: detail.state === 'error' ? detail.retry : () => managementAgent.refresh(machine, id) }
    : detail;
  return reading;
}
