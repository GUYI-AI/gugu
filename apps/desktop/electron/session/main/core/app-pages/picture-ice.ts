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

/**
 * The servers for one viewer. Video with a computer added over SSH never goes through the account's TURN servers: its
 * relay is the TURN server of the desktop that added it, which a watch over that SSH link brings (`relay`). The STUN
 * servers only help a direct connection, so a computer that cannot reach the account's backend goes on without them.
 */
export async function viewerIceServers(relay?: ProjectionRelay,
  overSsh: boolean = readServerConnectVia(process.env.GUGU_TASK_HOST_USER_DATA)?.via === 'ssh',
  account: () => Promise<RTCIceServer[]> = accountIceServers): Promise<RTCIceServer[]> {
  if (!relay && !overSsh) return account();
  const servers = await account().catch((error: unknown) => {
    log.warn('No STUN servers for a computer added over SSH', { error: String(error) });
    return [] as RTCIceServer[];
  });
  const stun = servers.filter((server) => [server.urls].flat().every((url) => url.startsWith('stun:')));
  return relay ? [...stun, relay] : stun;
}
