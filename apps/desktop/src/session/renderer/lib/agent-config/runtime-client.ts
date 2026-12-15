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
import { log } from '@renderer/utils/logger';

const AGENT_CONFIG_WIRE_CHANNEL = 'agent-config-wire';

export type AgentConfigRuntimeRpcClient = ReturnType<typeof createAgentConfigClientForPort>;

/** 本机一个,别的机器每台一个(#6264:登录、登录状态、模型凭据都问那台机器)。 */
const clientPromises = new Map<string, Promise<AgentConfigRuntimeRpcClient>>();

/** machine:null = 本机。 */
export function getAgentConfigRuntimeClient(machine: string | null = null): Promise<AgentConfigRuntimeRpcClient> {
  const key = machine ?? 'local';
  let promise = clientPromises.get(key);
  if (!promise) {
    const made = machine ? createRemoteAgentConfigRuntimeClient(machine) : createAgentConfigRuntimeClient();
    clientPromises.set(key, made);
    made.catch(() => { if (clientPromises.get(key) === made) clientPromises.delete(key); });
    promise = made;
  }
  return promise;
}

/** While this computer's client waits for its port: ask main for the port again, for the same wait. */
let askLocalPortAgain: (() => void) | null = null;

/**
 * A reset of a reading that waits on this client (replica `onReset`, the retry of a stalled first read): a port that has
 * not come is asked for again. The one wait already listening takes it (❌ a second wait and listener per retry, each of
 * which would build its own client when ports arrive). Another machine's client is not made through a port.
 */
export function askAgainForAgentConfigPort(machine: string | null = null): void {
  if (machine === null) askLocalPortAgain?.();
}

async function createAgentConfigRuntimeClient(): Promise<AgentConfigRuntimeRpcClient> {
  const portPromise = awaitWirePort(window, { channel: AGENT_CONFIG_WIRE_CHANNEL });
  const ask = () => electronApi().requestWirePort(AGENT_CONFIG_WIRE_CHANNEL);
  askLocalPortAgain = () => { void Promise.resolve(ask()).catch((error: unknown) => log.error('Agent config port asked again failed', { error })); };
  try {
    await ask();
    const port = (await portPromise) as DomPortLike;
    return createAgentConfigClientForPort(port);
  } finally {
    askLocalPortAgain = null;
  }
}

async function createRemoteAgentConfigRuntimeClient(deviceId: string): Promise<AgentConfigRuntimeRpcClient> {
  return client(agentConfigContract, connect(machineWireTransport(deviceId, AGENT_CONFIG_WIRE_CHANNEL)));
}

function createAgentConfigClientForPort(port: DomPortLike) {
  const transport = domPortTransport(port);
  return client(agentConfigContract, connect(transport));
}
