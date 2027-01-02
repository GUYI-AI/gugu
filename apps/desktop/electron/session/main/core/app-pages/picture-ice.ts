import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config';
import { egress } from '@gugu/core/shared/egress';
import { currentAccountAccessToken } from '@main/core/apps/account-token';

/**
 * The STUN and TURN servers for video between two of this account's computers, with a login that expires, asked of the
 * account's backend for each connection. Both ends of it use the same ones. Without an account there are none to ask for.
 */
export async function accountIceServers(): Promise<RTCIceServer[]> {
  const token = await currentAccountAccessToken();
  if (!token) return [];
  const response = await egress.fetch(`${getSupabaseUrl().replace(/\/+$/, '')}/functions/v1/ice-servers`, {
    method: 'POST', headers: { apikey: getSupabaseAnonKey(), authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`The connection servers could not be read (HTTP ${response.status})`);
  return (await response.json() as { iceServers: RTCIceServer[] }).iceServers;
}
