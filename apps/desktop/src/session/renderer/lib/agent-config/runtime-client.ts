import { agentConfigContract } from '@gugu/session-core/workspace-server/agent-config';
import {
  awaitWirePort,
  client,
  connect,
  domPortTransport,
  type DomPortLike,
} from '@gugu/session-wire';
import { electronApi } from '../electron-api';
import { machineWireTransport } from '../machine-clients';

const AGENT_CONFIG_WIRE_CHANNEL = 'agent-config-wire';

export type AgentConfigRuntimeRpcClient = ReturnType<typeof createAgentConfigClientForPort>;

/** 本机一个,别的机器每台一个(#6264:登录、登录状态、模型凭据都问那台机器)。 */
const clientPromises = new Map<string, Promise<AgentConfigRuntimeRpcClient>>();

/** machine:null = 本机。 */
export function getAgentConfigRuntimeClient(machine: string | null = null): Promise<AgentConfigRuntimeRpcClient> {
  const key = machine ?? 'local';
  let promise = clientPromises.get(key);
  if (!promise) {
    promise = machine ? createRemoteAgentConfigRuntimeClient(machine) : createAgentConfigRuntimeClient();
    clientPromises.set(key, promise);
    const made = promise;
    pendingClients.add(made);
    made.then(() => pendingClients.delete(made), () => { pendingClients.delete(made); if (clientPromises.get(key) === made) clientPromises.delete(key); });
  }
  return promise;
}

/** Clients whose port has not come yet. */
const pendingClients = new Set<Promise<AgentConfigRuntimeRpcClient>>();

/**
 * A person's retry after a reading did not answer (the new agent's model readings, `useModelReadDeadline`): a client whose
 * port never came is asked for again on the next read (its wait has no deadline); a client that came stays.
 */
export function forgetPendingAgentConfigRuntimeClient(machine: string | null = null): void {
  const key = machine ?? 'local';
  const promise = clientPromises.get(key);
  if (promise && pendingClients.has(promise)) clientPromises.delete(key);
}

async function createAgentConfigRuntimeClient(): Promise<AgentConfigRuntimeRpcClient> {
  const portPromise = awaitWirePort(window, { channel: AGENT_CONFIG_WIRE_CHANNEL });
  await electronApi().requestWirePort(AGENT_CONFIG_WIRE_CHANNEL);
  const port = (await portPromise) as DomPortLike;
  return createAgentConfigClientForPort(port);
}

async function createRemoteAgentConfigRuntimeClient(deviceId: string): Promise<AgentConfigRuntimeRpcClient> {
  return client(agentConfigContract, connect(machineWireTransport(deviceId, AGENT_CONFIG_WIRE_CHANNEL)));
}

function createAgentConfigClientForPort(port: DomPortLike) {
  const transport = domPortTransport(port);
  return client(agentConfigContract, connect(transport));
}
