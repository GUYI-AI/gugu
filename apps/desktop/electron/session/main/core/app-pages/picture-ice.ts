import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config';
import { egress } from '@gugu/core/shared/egress';
import { currentAccountAccessToken } from '@main/core/apps/account-token';
import { readServerConnectVia } from '@gugu/core/cloud/serverConnectVia';
import type { ProjectionRelay } from '@shared/extensions/projection-remote-rpc';
import { log } from '@main/lib/logger';

/**
 * The STUN and TURN servers for video between two of this account's computers, with a login that expires, asked of the
 * account's backend for each connection. Both ends of it use the same ones. Without an account there are none to ask for.
 */
export async function accountIceServers(): Promise<RTCIceServer[]> {
  const token = await currentAccountAccessToken();
  if (!token) return [];
  const response = await egress.fetch(`${getSupabaseUrl().replace(/\/+$/, '')}/functions/v1/ice-servers`, {
    method: 'POST', signal: AbortSignal.timeout(5_000), headers: { apikey: getSupabaseAnonKey(), authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`The connection servers could not be read (HTTP ${response.status})`);
  return (await response.json() as { iceServers: RTCIceServer[] }).iceServers;
}

/** The servers each end of one video connection is given: the source computer's and the viewer's. */
export type PeerServers = { source: RTCIceServer[]; viewer: RTCIceServer[] };

/**
 * Which servers, decided by the viewer. A viewer watching over its SSH link (`relay`, the TURN server of that desktop;
 * null when it could not run) never uses the account's TURN servers: both ends get STUN and the relay. Every other viewer
 * gets the account's STUN and TURN; a source added over SSH keeps to STUN itself and answers the viewer's TURN candidates
 * from outside. STUN only helps a direct connection, so without the account's backend an SSH watch goes on with the relay.
 */
export async function peerServers(relay?: ProjectionRelay | null,
  sourceOverSsh: boolean = readServerConnectVia(process.env.GUGU_TASK_HOST_USER_DATA)?.via === 'ssh',
  account: () => Promise<RTCIceServer[]> = accountIceServers): Promise<PeerServers> {
  const stunOnly = (servers: RTCIceServer[]) => servers.filter((server) => [server.urls].flat().every((url) => url.startsWith('stun:')));
  if (relay === undefined) {
    const servers = await account();
    return { source: sourceOverSsh ? stunOnly(servers) : servers, viewer: servers };
  }
  const servers = await account().catch((error: unknown) => {
    log.warn('No STUN servers for a watch over SSH', { error: String(error) });
    return [] as RTCIceServer[];
  });
  const both = relay ? [...stunOnly(servers), relay] : stunOnly(servers);
  return { source: both, viewer: both };
}
