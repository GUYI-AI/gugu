import { Capacitor } from '@capacitor/core'
import { PHONE_AGENT_HOSTING } from '@gugu/core/shared/phoneAgentHosting'

/** A protocol capability, never permission to use another platform's wire. */
export function nativePhoneAgentHostAvailable(os: 'ios' | 'android'): boolean {
  return PHONE_AGENT_HOSTING && Capacitor.isNativePlatform() && Capacitor.getPlatform() === os && Capacitor.isPluginAvailable('GuguAgent')
}
