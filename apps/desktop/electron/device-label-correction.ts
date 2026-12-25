import { renameDevice, type DeviceRpcClient } from '@gugu/core/cloud/devices'
import { isIpLikeLabel } from '@gugu/core/shared/ipLikeLabel'
import { makeIdentityClient } from './supabase'

/**
 * This computer's device row was named, long ago, after an IP taken from the host name (`192`), and the computer can
 * name itself now: rename the row, by the process that writes it (design §12: the device row has one writer). A row
 * the person renamed (`label_customized_at`) is never touched. At most once per process and row; a failure tries again
 * next start.
 */
const corrected = new Set<string>()
export async function correctIpLikeDeviceLabel(getAuth: () => Promise<{ accessToken?: string | null } | null>, deviceId: string, label: string): Promise<void> {
  if (corrected.has(deviceId) || isIpLikeLabel(label) || label.trim() === '') return
  corrected.add(deviceId)
  try {
    const auth = await getAuth()
    if (!auth?.accessToken) throw new Error('not signed in')
    const client = makeIdentityClient(auth.accessToken)
    const { data, error } = await client.from('gugu_devices').select('label, label_customized_at').eq('device_id', deviceId).maybeSingle()
    if (error || !data) throw new Error(error?.message ?? 'no row')
    const row = data as { label: unknown; label_customized_at: unknown }
    if (row.label_customized_at || typeof row.label !== 'string' || !isIpLikeLabel(row.label)) return
    await renameDevice(client as unknown as DeviceRpcClient, deviceId, label)
  } catch {
    corrected.delete(deviceId)
  }
}
