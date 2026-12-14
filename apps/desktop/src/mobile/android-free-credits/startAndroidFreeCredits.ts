// 安卓这一端的免费额度认领:账号在这台手机上登录(或启动时已登录、换号)时认领,与桌面主进程同一份规矩
// (shared/device-free-credits.ts)。只用手机的新号原来从没认领过,注册礼包和免费档每期额度都是 0。
import { Capacitor } from '@capacitor/core'
import { officialServicesEnabled } from '@gugu/core/cloud/optionalServices'
import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { claimDeviceFreeCredits, isSettledClaim } from '../../../shared/device-free-credits'
import { authBoundedFetch } from '@/lib/authBoundedFetch'
import { refreshSpendingPower } from '@/lib/billing'
import { rendererLogger } from '@/lib/log'
import { getRendererSession, observeRendererSession } from '@/lib/sessionPublication'
import { nativePhoneActions } from '../phone-device/nativePhoneActions'
import { androidClaimStore } from './androidFreeCreditsStatus'

const log = rendererLogger('billing/device-claim')

const available = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('GuguPhoneActions')

/** 认领失败(网络、RPC、原生标识读不到)或邮箱还没确认时,这次启动里再问的间隔;问完这几次就等下次启动。 */
const RETRY_MS = [15_000, 60_000, 300_000]

/**
 * 每个账号一份,模块级:页面重挂(effect 拆了又装)时,正在问的不会再发一次,问定了的不会再问。
 * 「正在问」和「问定了」分开记:一次失败不能把这个账号整次启动都挡在外面(新号会一直停在 0)。
 */
type OwnerClaim = { inFlight: boolean; done: boolean; failures: number; retry?: ReturnType<typeof setTimeout> }
const owners = new Map<string, OwnerClaim>()

async function claimFor(userId: string, accessToken: string, again: () => void): Promise<void> {
  const owner = owners.get(userId) ?? { inFlight: false, done: false, failures: 0 }
  owners.set(userId, owner)
  if (owner.inFlight || owner.done || owner.failures > RETRY_MS.length) return
  clearTimeout(owner.retry)
  owner.inFlight = true
  const outcome = await claimDeviceFreeCredits({
    machineId: async () => (await nativePhoneActions.freeCreditsDeviceId()).id,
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
    store: androidClaimStore,
    warn: (message) => log.warn({ ownerUserId: userId }, message),
  }, { userId, accessToken })
  owner.inFlight = false
  if (outcome) log.info({ ownerUserId: userId, ...outcome }, 'device free credits claim')
  // device_full 这次启动不再问(名额是这台设备的事,下次启动再问一次);not_confirmed 等邮箱确认,按失败重试。
  if (outcome && (isSettledClaim(outcome.status) || outcome.status === 'device_full')) {
    owner.done = true
    // 云端刚答的 granted / already_claimed(包括上次发成了、回包丢了):让已经读过 0 的额度面板重读。
    if (outcome.answered && isSettledClaim(outcome.status)) void refreshSpendingPower()
    return
  }
  owner.failures += 1
  const wait = RETRY_MS[owner.failures - 1]
  if (wait !== undefined) owner.retry = setTimeout(again, wait)
}

export function startAndroidFreeCredits(): () => void {
  if (!available() || !officialServicesEnabled()) return () => {}
  const claimForCurrentOwner = () => {
    const session = getRendererSession()
    if (session) void claimFor(session.user.id, session.access_token, claimForCurrentOwner)
  }
  // 登录 / 换号 / 令牌刷新、网络回来:都是再问一次的时机(受 RETRY_MS 的次数限制)。
  const stopSession = observeRendererSession(claimForCurrentOwner)
  window.addEventListener('online', claimForCurrentOwner)
  claimForCurrentOwner()
  return () => {
    stopSession()
    window.removeEventListener('online', claimForCurrentOwner)
    for (const owner of owners.values()) clearTimeout(owner.retry)
  }
}
