import { acpApiContract } from '@gugu/session-core/acp/client';
import {
  awaitWirePort,
  client,
  reconnectingTransport,
  domPortTransport,
  type DomPortLike,
  type WireTransport,
} from '@gugu/session-wire';
import { electronApi } from '../electron-api';
import { machineRuntime } from '../machine-clients';
import { connectAcpLiveState } from './acp-live-connection';

const ACP_WIRE_CHANNEL = 'acp-wire';

export type AcpRuntimeRpcClient = ReturnType<typeof createAcpClientForPort>;

let localClient: Promise<AcpRuntimeRpcClient> | undefined;
let localTransport: WireTransport | undefined;

/** Remote clients live only for the account bridge that opened them. */
export async function getAcpRuntimeClient(machine: string | null = null): Promise<AcpRuntimeRpcClient> {
  if (machine) return machineRuntime(machine, ACP_WIRE_CHANNEL, createAcpClient);
  if (!localClient) {
    const pending = createAcpRuntimeClient();
    localClient = pending;
    void pending.catch(() => { if (localClient === pending) localClient = undefined; });
  }
  return localClient;
}

export function resetAcpRuntimeClient(): void {
  localTransport?.close?.();
  localTransport = undefined;
  localClient = undefined;
}

async function createAcpRuntimeClient(): Promise<AcpRuntimeRpcClient> {
  return createAcpClientForPort(await requestAcpWirePort());
}

async function requestAcpWirePort(): Promise<DomPortLike> {
  const portPromise = awaitWirePort(window, { channel: ACP_WIRE_CHANNEL });
  await electronApi().requestWirePort(ACP_WIRE_CHANNEL);
  return (await portPromise) as DomPortLike;
}

function createAcpClientForPort(port: DomPortLike) {
  let initial: DomPortLike | null = port;
  const transport = reconnectingTransport(async () => {
    const current = initial ?? await requestAcpWirePort();
    initial = null;
    return domPortTransport(current);
  });
  localTransport = transport;
  return createAcpClient(transport);
}

function createAcpClient(transport: WireTransport) {
  const connection = connectAcpLiveState(transport);
  return Object.assign(client(acpApiContract, connection), { connection });
}
