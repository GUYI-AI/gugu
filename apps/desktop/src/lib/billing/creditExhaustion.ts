import type { CloudComputerFailureKind } from '@gugu/core/cloud/cloudComputer'
import { billingLinksAvailable } from '@/lib/appLinks'
import { translateSessionMessage, type SessionMessageValues } from '@renderer/localization/locale-store'
import { openCreditSettings } from './settingsDestination'

type Translate = (key: 'transcript.creditsExhausted' | 'transcript.creditsExhaustedReadonly' | 'transcript.rechargeCredits', values?: SessionMessageValues) => string

/** The conversation's credit refusal and top-up destination, for surfaces outside the transcript. */
export function creditExhaustionPrompt(translate: Translate = translateSessionMessage) {
  if (!billingLinksAvailable()) return { text: translate('transcript.creditsExhaustedReadonly') }
  const label = translate('transcript.rechargeCredits')
  return { text: translate('transcript.creditsExhausted', { recharge: label }), action: { label, onClick: openCreditSettings } }
}

export function wakeCreditPrompt(kind: CloudComputerFailureKind | undefined, connected: boolean) {
  return !connected && kind === 'credits_exhausted' ? creditExhaustionPrompt() : null
}
