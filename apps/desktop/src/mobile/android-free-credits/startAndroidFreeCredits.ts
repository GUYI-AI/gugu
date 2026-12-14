// 安卓这一端的免费额度认领:账号在这台手机上登录(或启动时已登录、换号)时认领一次,与桌面主进程同一份规矩
// (shared/device-free-credits.ts)。只用手机的新号原来从没认领过,注册礼包和免费档每期额度都是 0。
import { Capacitor } from '@capacitor/core'
import { officialServicesEnabled } from '@gugu/core/cloud/optionalServices'
import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { claimDeviceFreeCredits } from '../../../shared/device-free-credits'
import { authBoundedFetch } from '@/lib/authBoundedFetch'
import { refreshSpendingPower } from '@/lib/billing'
import { rendererLogger } from '@/lib/log'
import { getRendererSession, observeRendererSession } from '@/lib/sessionPublication'
import { nativePhoneActions } from '../phone-device/nativePhoneActions'
import { androidClaimStore } from './androidFreeCreditsStatus'

const log = rendererLogger('billing/device-claim')

const available = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('GuguPhoneActions')

export function startAndroidFreeCredits(): () => void {
  if (!available() || !officialServicesEnabled()) return () => {}
  // 每个账号每次启动问一次(与桌面「owner 确立时认领一次」同口径);device_full / not_confirmed 下次启动再问。
  const asked = new Set<string>()
  const claimForCurrentOwner = () => {
    const session = getRendererSession()
    if (!session || asked.has(session.user.id)) return
    asked.add(session.user.id)
    const auth = { userId: session.user.id, accessToken: session.access_token }
    void claimDeviceFreeCredits({
      machineId: async () => (await nativePhoneActions.freeCreditsDeviceId()).id,
      claim: async (accessToken, deviceHash) => {
        const client = createGuguSupabaseClient({
          schema: 'billing',
          accessToken: async () => accessToken,
          wrapFetch: next => (input, init) => authBoundedFetch(input, init, next),
        })
        const { data, error } = await client.rpc('claim_device_free_credits', { p_device_hash: deviceHash })
        if (error) throw new Error(error.message)
        return data
      },
      store: androidClaimStore,
      warn: (message) => log.warn({ ownerUserId: auth.userId }, message),
    }, auth).then((status) => {
      if (status) log.info({ ownerUserId: auth.userId, status }, 'device free credits claim')
      // 刚发下来的注册礼包和本期额度:让已经读过 0 的额度面板重读。
      if (status === 'granted') void refreshSpendingPower()
    })
  }
  const stop = observeRendererSession(claimForCurrentOwner)
  claimForCurrentOwner()
  return stop
}
