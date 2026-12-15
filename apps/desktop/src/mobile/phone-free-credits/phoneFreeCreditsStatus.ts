// 这台手机(安卓、iOS)记下的免费额度认领结果:认领(startPhoneFreeCredits)写它,「我的 → 账户」经 platform 读它。
// 平台层(platform/capacitor.ts、platform/ios.ts)只引这一份;认领那份要引额度刷新(@/lib/billing → 连接 → supabase),
// 平台层引它会让每个引平台的模块都连带起这一串、并成环(arch-ratchet)。
import { readDeviceClaimStatus, type DeviceClaimRecord, type DeviceClaimStatus, type DeviceClaimStore } from '../../../shared/device-free-credits'
import { getRendererSession } from '@/lib/sessionPublication'

const STORE_KEY = 'gugu.deviceFreeCredits.v1'

function readRecord(): DeviceClaimRecord {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' ? parsed as DeviceClaimRecord : {}
  } catch {
    return {}
  }
}

export const phoneClaimStore: DeviceClaimStore = {
  read: async () => readRecord(),
  // 读-改-写在同一个同步段里:换号时两个账号的认领交错,也只改各自那一格。
  record: async (userId, status) => { localStorage.setItem(STORE_KEY, JSON.stringify({ ...readRecord(), [userId]: status })) },
}

/** 「我的 → 账户」读这台手机给这个账号认领的结果(device_full 时提示)。 */
export async function readPhoneFreeCreditsStatus(expectedUserId?: string): Promise<DeviceClaimStatus | null> {
  const userId = getRendererSession()?.user.id
  return userId && (expectedUserId === undefined || expectedUserId === userId)
    ? readDeviceClaimStatus(phoneClaimStore, userId)
    : null
}
