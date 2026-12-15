// 手机这一端(安卓、iOS)的免费额度认领:账号在这台手机上登录(或启动时已登录、换号)时认领,与桌面主进程同一份规矩
// (shared/device-free-credits.ts)。只用手机的新号原来从没认领过,注册礼包和免费档每期额度都是 0。
import { Capacitor, registerPlugin } from '@capacitor/core'
import { officialServicesEnabled } from '@gugu/core/cloud/optionalServices'
import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { claimDeviceFreeCredits, isSettledClaim } from '../../../shared/device-free-credits'
import { authBoundedFetch } from '@/lib/authBoundedFetch'
import { refreshSpendingPower } from '@/lib/billing'
import { rendererLogger } from '@/lib/log'
import { getRendererSession, observeRendererSession } from '@/lib/sessionPublication'
import { nativePhoneActions } from '../phone-device/nativePhoneActions'
import { phoneClaimStore } from './phoneFreeCreditsStatus'

const log = rendererLogger('billing/device-claim')

/** iOS 的标识是 identifierForVendor(GuguViewController.swift 的 GuguDeviceIdentityPlugin);安卓是 ANDROID_ID。 */
const iosDeviceIdentity = registerPlugin<{ freeCreditsDeviceId(): Promise<{ id: string }> }>('GuguDeviceIdentity')

/** 这台手机交给认领的原生标识(只在本机,交给云端前先哈希);拿不到这个原生能力的壳不认领。 */
function nativeDeviceId(): (() => Promise<{ id: string }>) | null {
  const platform = Capacitor.getPlatform()
  if (platform === 'android' && Capacitor.isPluginAvailable('GuguPhoneActions')) return () => nativePhoneActions.freeCreditsDeviceId()
  if (platform === 'ios' && Capacitor.isPluginAvailable('GuguDeviceIdentity')) return () => iosDeviceIdentity.freeCreditsDeviceId()
  return null
}

/** 认领失败(网络、RPC、原生标识读不到)或邮箱还没确认时,这次启动里再问的间隔;连第一次最多问 4 次,问完等下次启动。 */
const RETRY_MS = [15_000, 60_000, 300_000]

/**
 * 每个账号一份,模块级:页面重挂(effect 拆了又装)时,正在问的不会再发一次,问定了的不会再问。
 * 「正在问」「问定了」「下次最早几时问」分开记:
 * - 一次失败不能把这个账号整次启动挡在外面(新号会一直停在 0);
 * - 退避期间的唤醒(会话重发、令牌刷新)只是「到点了吗」,❌ 算一次尝试 —— 否则一串唤醒几百毫秒内就把次数用光,服务恢复时已无次可问;
 * - 计时器属于定它的那个账号:到点时那个账号不在登录,就等它再登录时问(这时已到点),❌ 替当前账号问、❌ 打掉当前账号自己的计时。
 */
type OwnerClaim = { inFlight: boolean; done: boolean; failures: number; notBefore: number; timer?: ReturnType<typeof setTimeout> }
const owners = new Map<string, OwnerClaim>()
let mounted = 0

function ownerClaim(userId: string): OwnerClaim {
  let owner = owners.get(userId)
  if (!owner) owners.set(userId, owner = { inFlight: false, done: false, failures: 0, notBefore: 0 })
  return owner
}

/** 这个账号该问就问;没到点就只确保它自己的计时器在走。 */
function wake(userId: string): void {
  const owner = ownerClaim(userId)
  if (!mounted || owner.inFlight || owner.done || owner.failures > RETRY_MS.length) return
  const wait = owner.notBefore - Date.now()
  if (wait > 0) {
    owner.timer ??= setTimeout(() => { owner.timer = undefined; wake(userId) }, wait)
    return
  }
  const session = getRendererSession()
  if (session?.user.id === userId) void attempt(userId, session.access_token, owner)
}

async function attempt(userId: string, accessToken: string, owner: OwnerClaim): Promise<void> {
  owner.inFlight = true
  const outcome = await claimDeviceFreeCredits({
    machineId: async () => {
      const read = nativeDeviceId()
      if (!read) throw new Error('native device id unavailable')
      return (await read()).id
    },
    claim: async (token, deviceHash) => {
      const client = createGuguSupabaseClient({
        schema: 'billing',
        accessToken: async () => token,
        wrapFetch: next => (input, init) => authBoundedFetch(input, init, next),
      })
      const { data, error } = await client.rpc('claim_device_free_credits', { p_device_hash: deviceHash })
      if (error) throw new Error(error.message)
      return data
    },
    store: phoneClaimStore,
    warn: (message) => log.warn({ ownerUserId: userId }, message),
  }, { userId, accessToken })
  owner.inFlight = false
  if (outcome) log.info({ ownerUserId: userId, ...outcome }, 'device free credits claim')
  // device_full 这次启动不再问(名额是这台设备的事,下次启动再问一次);not_confirmed 等邮箱确认,按失败重试。
  if (outcome && (isSettledClaim(outcome.status) || outcome.status === 'device_full')) {
    owner.done = true
    // 云端刚答的 granted / already_claimed(包括上次发成了、回包丢了):让已经读过 0 的额度面板重读 ——
    // 只在答的还是当前账号时;已换号的,它再登录时额度本来就会重读。
    if (outcome.answered && isSettledClaim(outcome.status) && getRendererSession()?.user.id === userId) void refreshSpendingPower()
    return
  }
  owner.failures += 1
  const delay = RETRY_MS[owner.failures - 1]
  if (delay === undefined) return
  owner.notBefore = Date.now() + delay
  wake(userId)
}

export function startPhoneFreeCredits(): () => void {
  if (!nativeDeviceId() || !officialServicesEnabled()) return () => {}
  mounted += 1
  // 登录 / 换号 / 令牌刷新:当前账号「到点了就问」。
  const wakeCurrentOwner = () => {
    const userId = getRendererSession()?.user.id
    if (userId) wake(userId)
  }
  const stopSession = observeRendererSession(wakeCurrentOwner)
  wakeCurrentOwner()
  return () => {
    stopSession()
    mounted -= 1
    if (mounted) return
    for (const owner of owners.values()) { clearTimeout(owner.timer); owner.timer = undefined }
  }
}
