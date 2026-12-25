import { showModal } from '@renderer/lib/modal/modal-provider'
import { translateSessionMessage as translate } from '@renderer/localization/locale-store'
import { REGION_MODELS } from '@gugu/core/shared/regionModels'
import { sitePage } from '@gugu/core/shared/siteOrigin'
import { i18n } from '@/i18n'
import { rendererLogger } from '@/lib/log'
import { ownSettings, readOwnSettings, updateOwnSettingsKey } from '@/lib/ownSettings'
import { replicaAccount } from '@/lib/replica'

/**
 * The first voice input asks before it starts: until the person says so, no microphone, no connection and no upload.
 * The answer is a key of the account's own `user` settings row, so it is asked once, not once per device.
 * Its value is who turns the recordings into text: another service has to ask again.
 */
const KEY = 'voiceInputConsent'
const RECIPIENT = REGION_MODELS.voiceInput.recipient
const log = rendererLogger('voice/consent')
const agreed = (config: Record<string, unknown> | undefined) => config?.[KEY] === RECIPIENT
/** Agreed here, whether or not the account could store it yet. */
let agreedHere: string | undefined

/**
 * Reading the policy answers nothing: its voice section opens outside and the question stays. A build without a site has no link.
 * Focus starts on the sentence, not on the link: Enter right after the question appears opens no page.
 */
function consentBody() {
  const policy = sitePage(`${i18n.language === 'zh-CN' ? 'zh' : 'en'}/privacy.html#voice`)
  return <>
    <p data-autofocus tabIndex={-1} className="outline-none">{translate('voice.consentBody')}</p>
    {policy ? <a href={policy} target="_blank" rel="noopener noreferrer" className="self-start underline underline-offset-2">{translate('voice.consentPolicy')}</a> : null}
  </>
}

/** What this device already knows, at once: a recording after the first one waits for nothing. */
export function hasVoiceConsent(userId: string | undefined): boolean {
  return !!userId && (agreedHere === userId || replicaAccount().id === userId && agreed(ownSettings.peekValue('user')))
}

/**
 * Asks, unless the account already agreed on another device. False = not now; the next press asks again.
 * With no account there is nothing to read or to keep the answer in: every press asks.
 */
export async function askVoiceConsent(userId: string | undefined): Promise<boolean> {
  const known = userId ? await readOwnSettings(userId, 'user').catch(() => undefined) : undefined
  if (!agreed(known)) {
    const yes = await new Promise<boolean>(resolve => showModal('confirmActionModal', {
      title: translate('voice.consentTitle'),
      description: consentBody(),
      confirmLabel: translate('voice.consentStart'),
      variant: 'default',
      onSuccess: () => resolve(true),
      onClose: () => resolve(false),
    }))
    if (!yes || !userId) return yes
    updateOwnSettingsKey(userId, 'user', KEY, () => RECIPIENT).catch((error: unknown) => {
      log.error({ error: String(error) }, 'voice consent not stored on the account')
    })
  }
  agreedHere = userId
  return true
}
