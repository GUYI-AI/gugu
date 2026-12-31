// 这台手机交给认领的原生标识:免费额度和云电脑试用都按它限领。只在本机,交给云端前先哈希。
import { Capacitor, registerPlugin } from '@capacitor/core'
import { deviceClaimHash } from '../../../shared/device-free-credits'
import { nativePhoneActions } from '../phone-device/nativePhoneActions'

/** iOS 的标识是 identifierForVendor(GuguViewController.swift 的 GuguDeviceIdentityPlugin);安卓是 ANDROID_ID。 */
const iosDeviceIdentity = registerPlugin<{ freeCreditsDeviceId(): Promise<{ id: string }> }>('GuguDeviceIdentity')

/** 拿不到这个原生能力的壳 = null。 */
export function nativeDeviceId(): (() => Promise<{ id: string }>) | null {
  const platform = Capacitor.getPlatform()
  if (platform === 'android' && Capacitor.isPluginAvailable('GuguPhoneActions')) return () => nativePhoneActions.freeCreditsDeviceId()
  if (platform === 'ios' && Capacitor.isPluginAvailable('GuguDeviceIdentity')) return () => iosDeviceIdentity.freeCreditsDeviceId()
  return null
}

export async function readPhoneDeviceClaimHash(): Promise<string> {
  const deviceId = nativeDeviceId()
  if (!deviceId) throw new Error('this shell has no device identifier')
  return deviceClaimHash((await deviceId()).id)
}
