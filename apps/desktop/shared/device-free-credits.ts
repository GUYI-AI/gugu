// 免费额度跟设备走(官方会员口径「免费额度跟设备走」,owner 2026-09-25):
// 账号在这台设备上确立 owner(登录 / 启动时已登录 / 换号)时认领一次;一台设备最多给 5 个账号发。
// 云端 billing.claim_device_free_credits 幂等(按账号、按设备加事务锁,free_credit_claims.user_id 唯一,礼包一号一次);
// 本地记下结果,认领过的账号不再调。调用失败 / 旧库没有这个函数 ⇒ 记一笔警告、返回 null,由调用方决定何时再问。❌ 挡登录。
// 桌面主进程(electron/device-free-credits-host.ts)与手机壳(src/mobile/phone-free-credits,安卓和 iOS)共用这一份:
// 各端只给自己的硬件标识和本地记账处。
import { teamAccountTokenHint } from './team-account-claims'

export type DeviceClaimStatus = 'granted' | 'already_claimed' | 'device_full' | 'not_confirmed'
export type DeviceClaimRecord = Partial<Record<string, DeviceClaimStatus>>

const STATUSES: readonly DeviceClaimStatus[] = ['granted', 'already_claimed', 'device_full', 'not_confirmed']
/** 这两种之后这个账号在本机不必再问;device_full / not_confirmed 下次启动再问一次(便宜,且状态可能变)。 */
const SETTLED: readonly DeviceClaimStatus[] = ['granted', 'already_claimed']

export function isDeviceClaimStatus(value: unknown): value is DeviceClaimStatus {
  return STATUSES.includes(value as DeviceClaimStatus)
}

/** 设备哈希:硬件标识不出本机,云端只见这串。 */
export async function deviceClaimHash(machineId: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`gugu-device-v1:${machineId}`))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** 本机记账处:读坏 / 读不到按空记账处处理。`record` 只改这一个账号那一格(换号时两个账号的认领交错,❌ 拿请求前的整份快照覆盖)。 */
export interface DeviceClaimStore {
  read: () => Promise<DeviceClaimRecord>
  record: (userId: string, status: DeviceClaimStatus) => Promise<void>
}

/** `answered`:这次是云端答的(不是本机记账处里早就记下的)——刚答的 granted / already_claimed 才值得让额度面板重读。 */
export type DeviceClaimOutcome = { status: DeviceClaimStatus; answered: boolean }

export interface DeviceClaimDeps {
  /** 本机硬件标识(桌面 IOPlatformUUID / MachineGuid / machine-id,安卓 ANDROID_ID)。 */
  machineId: () => Promise<string>
  /** 调 RPC,返回 data;出错抛。 */
  claim: (accessToken: string, deviceHash: string) => Promise<unknown>
  store: DeviceClaimStore
  warn: (message: string) => void
}

export async function readDeviceClaimStatus(store: DeviceClaimStore, userId: string): Promise<DeviceClaimStatus | null> {
  return (await store.read())[userId] ?? null
}

/** 这个账号在本机已经认领定了(granted / already_claimed):不必再问。 */
export function isSettledClaim(status: DeviceClaimStatus | null | undefined): boolean {
  return !!status && SETTLED.includes(status)
}

/** 认领一次。永不抛:失败返回 null(何时再问由调用方定)。 */
export async function claimDeviceFreeCredits(
  deps: DeviceClaimDeps,
  auth: { userId: string; accessToken: string },
): Promise<DeviceClaimOutcome | null> {
  if (teamAccountTokenHint(auth.accessToken) !== 'personal') return null
  try {
    const known = (await deps.store.read())[auth.userId]
    if (isSettledClaim(known)) return { status: known!, answered: false }
    const data = await deps.claim(auth.accessToken, await deviceClaimHash(await deps.machineId()))
    const status = (data as { status?: unknown } | null)?.status
    if (!isDeviceClaimStatus(status)) throw new Error(`unexpected claim result ${JSON.stringify(data)}`)
    await deps.store.record(auth.userId, status)
    return { status, answered: true }
  } catch (error) {
    deps.warn(`device free credits claim skipped: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}
