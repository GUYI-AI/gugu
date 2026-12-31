import '@/i18n/registerSettingsCatalog'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { showModal } from '@renderer/lib/modal/modal-provider'
import { usePhoneAgentsCreatable } from '@/lib/devices/phoneAgentsOffered'
import { messageForUser } from '@/lib/userFacingError'
import { platform } from '@/platform'
import { useAuth } from '@/store/auth'
import { iosHostRuntime, useIOSHostRuntimeSnapshot } from '../ios-host/iosHostRuntime'
import { enablePhoneAgentHost, restartPhoneAgentHost, usePhoneDevice } from '../phone-device/phoneDeviceRuntime'
import { phoneSettingsSaved, usePhoneDeviceSettings } from '../phone-device/phoneDeviceSettings'
import { phoneHostFailed } from './phoneHostFailed'
import { usePhoneHostIdentity } from './usePhoneHostIdentity'

/**
 * Turning on what runs agents on this phone, for a task that is to start here; the phone is a machine once it is ready.
 * `deviceId` null: this device runs none, or which phone it is is not known. `failed`: it is on and will not get ready.
 * `start`: how the last turning on goes.
 */
export function usePhoneAgentSwitch() {
  const { t } = useTranslation('settings', { keyPrefix: 'devices.phoneActions.host' })
  const ownerId = useAuth().user?.id ?? null
  const offered = usePhoneAgentsCreatable() && platform.capabilities.phoneAgentHost
  const { ios, deviceId } = usePhoneHostIdentity(ownerId)
  const settings = usePhoneDeviceSettings(ownerId)
  const { host, link } = usePhoneDevice()
  const { phase, host: iosHost } = useIOSHostRuntimeSnapshot()
  const [start, setStart] = useState<{ error?: string } | null>(null)
  const on = ios ? phase !== 'stopped' : settings.hostEnabled
  const failed = on && (ios ? phoneHostFailed(iosHost, phase === 'failed')
    : phoneHostFailed(host?.ownerId === ownerId ? host : null, link.state === 'error'))
  /** An iPhone turns it on by itself at sign-in; Android has nothing saved until asked. Off otherwise is the person's choice. */
  const agreed = (owner: string) => on || (!ios && !phoneSettingsSaved(owner)) || new Promise<boolean>((resolve) => showModal('confirmActionModal', {
    title: t('turnOnTitle'), description: t('turnOnHint'), confirmLabel: t('turnOn'), variant: 'default',
    onSuccess: () => resolve(true), onClose: () => resolve(false),
  }))
  return {
    deviceId: offered ? deviceId : null,
    failed,
    start: start && { error: start.error ?? (failed ? t('failed') : null), words: t('starting') },
    reset: () => setStart(null),
    /** false: the person said no, or it could not be turned on (said in `start`). */
    turnOn: async () => {
      if (!ownerId || !await agreed(ownerId)) return false
      setStart({})
      try {
        if (ios) { if (!on || failed) await iosHostRuntime.retry() }
        else if (failed) await restartPhoneAgentHost(ownerId)
        else if (!on) await enablePhoneAgentHost(ownerId)
        return true
      } catch (error) {
        setStart({ error: messageForUser(error, { fallback: t('failed'), scope: 'phone-create' }) })
        return false
      }
    },
  }
}
