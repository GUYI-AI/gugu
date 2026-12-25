import { Capacitor } from '@capacitor/core'
import { useReplica } from '@/lib/replica'
import { phoneInstallation } from '../phone-device/phoneInstallation'
import { phoneMaker, type PhoneMaker } from './notificationStep'

/** null: still reading. An iPhone has no maker to read; an unreadable installation counts as a maker we do not know. */
export function usePhoneMaker(): PhoneMaker | null {
  const ios = Capacitor.getPlatform() === 'ios'
  const reading = useReplica(phoneInstallation, ios ? null : [])
  if (ios) return phoneMaker()
  if (reading.state === 'unknown') return null
  return reading.state === 'value' ? phoneMaker(reading.value.info.brand, reading.value.info.manufacturer) : phoneMaker()
}
