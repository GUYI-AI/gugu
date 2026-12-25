import { agentConfigContract } from '@gugu/session-core/workspace-server/agent-config';
import {
  awaitWirePort,
  client,
  connect,
  domPortTransport,
  type DomPortLike,
} from '@gugu/session-wire';
import { electronApi } from '../electron-api';
import { machineRuntime } from '../machine-clients';

const AGENT_CONFIG_WIRE_CHANNEL = 'agent-config-wire';

export type AgentConfigRuntimeRpcClient = ReturnType<typeof createAgentConfigClientForPort>;

let localClient: Promise<AgentConfigRuntimeRpcClient> | undefined;

/** Remote clients live only for the account bridge that opened them. */
export async function getAgentConfigRuntimeClient(machine: string | null = null): Promise<AgentConfigRuntimeRpcClient> {
  if (machine) return machineRuntime(machine, AGENT_CONFIG_WIRE_CHANNEL, transport => client(agentConfigContract, connect(transport)));
  if (!localClient) {
    const pending = createAgentConfigRuntimeClient();
    localClient = pending;
    void pending.catch(() => { if (localClient === pending) localClient = undefined; });
  }
  return localClient;
}

async function createAgentConfigRuntimeClient(): Promise<AgentConfigRuntimeRpcClient> {
  const portPromise = awaitWirePort(window, { channel: AGENT_CONFIG_WIRE_CHANNEL });
  await electronApi().requestWirePort(AGENT_CONFIG_WIRE_CHANNEL);
  const port = (await portPromise) as DomPortLike;
  return createAgentConfigClientForPort(port);
}

function createAgentConfigClientForPort(port: DomPortLike) {
  const transport = domPortTransport(port);
  // @@@port-ends-with-its-host - the port ends with the host that opened it (another account's process after a switch),
  // and a call posted on an ended port never settles: the next call opens a port to the host serving then.
  transport.onDisconnect(() => { localClient = undefined; });
  return client(agentConfigContract, connect(transport));
}
