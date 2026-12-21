import { showModal } from '@renderer/lib/modal/modal-provider'
import { translateSessionMessage as translate } from '@renderer/localization/locale-store'
import { rendererLogger } from '@/lib/log'
import { ownSettings, readOwnSettings, updateOwnSettingsKey } from '@/lib/ownSettings'
import { replicaAccount } from '@/lib/replica'

/**
 * Dictation sends recordings abroad, so a person agrees before the first one: until then no microphone, no connection
 * and no upload. The answer is a key of the account's own `user` settings row, so it is asked once, not once per device.
 * Its value is who receives the recordings: another recipient has to ask again.
 */
const KEY = 'voiceInputConsent'
const RECIPIENT = 'openai'
const log = rendererLogger('voice/consent')
const agreed = (config: Record<string, unknown> | undefined) => config?.[KEY] === RECIPIENT
/** Agreed here, whether or not the account could store it yet. */
let agreedHere: string | undefined

/** What this device already knows, at once: a recording after the first one waits for nothing. */
export function hasVoiceConsent(userId: string): boolean {
  return agreedHere === userId || replicaAccount().id === userId && agreed(ownSettings.peekValue('user'))
}

/** Asks, unless the account already agreed on another device. False = not now; the next press asks again. */
export async function askVoiceConsent(userId: string): Promise<boolean> {
  const known = await readOwnSettings(userId, 'user').catch(() => undefined)
  if (!agreed(known)) {
    const yes = await new Promise<boolean>(resolve => showModal('confirmActionModal', {
      title: translate('voice.consentTitle'),
      description: translate('voice.consentBody'),
      confirmLabel: translate('voice.consentAgree'),
      variant: 'default',
      onSuccess: () => resolve(true),
      onClose: () => resolve(false),
    }))
    if (!yes) return false
    updateOwnSettingsKey(userId, 'user', KEY, () => RECIPIENT).catch((error: unknown) => {
      log.error({ error: String(error) }, 'voice consent not stored on the account')
    })
  }
  agreedHere = userId
  return true
}
