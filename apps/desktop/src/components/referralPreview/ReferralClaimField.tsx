import { useId, useState, type MutableRefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { normalizeReferralCode, parseReferralLink } from '@gugu/core/shared/referralLink'
import { claimMyReferral } from '@/lib/referrals'
import { refreshReferralReadings } from '@/lib/referralReplicas'
import { clearPersonalReferral, pendingPersonalReferral } from '@/lib/referralPending'
import { Button } from '../ui/Button'
import { useReferral } from './useReferral'
import { clearViewState, takeLegacyLocalStorage, useViewState, writeViewState, type ViewPanel } from '@/lib/viewStateTable'

const referralDraftOf = (userId: string): ViewPanel => ({ conversation: 'account:referral', panel: 'draft', account: userId })
for (const prefix of ['gugu:referral-entry-review:', 'gugu:referral-code:']) {
  takeLegacyLocalStorage(key => key.startsWith(prefix), (key, text) => {
    if (text) writeViewState(referralDraftOf(key.slice(prefix.length)), { text })
  })
}

/** Confirms a typed source on the owner's own action. With `claimOnContinue` the surrounding step's Continue is that
 * action (first run): the field has no button of its own, and the step waits for the claim before it moves on. */
export type ClaimOnContinue = MutableRefObject<(() => Promise<boolean>) | null>

export function ReferralClaimField({ userId, claimOnContinue }: { userId: string; claimOnContinue?: ClaimOnContinue }) {
  const fieldId = useId()
  const { t } = useTranslation('main')
  const { data, failed, reload } = useReferral(userId)
  const { draft, busy, status, change, submit } = useReferralClaim(userId)
  // An empty field, or an account that has a source already or can no longer add one, has nothing to confirm.
  const settled = !!data?.attribution || (!!data && !data.claim_available)
  if (claimOnContinue) claimOnContinue.current = () => settled || !draft.trim() ? Promise.resolve(true) : submit()
  if (data?.attribution) return <p role="status" className="m-0 text-[var(--muted-fg)]">{t('referrals.confirmedSource', { code: data.attribution.code })}</p>
  if (data && !data.claim_available) return <p className="m-0 text-[var(--muted-fg)]">{t('referrals.claimUnavailable')}</p>
  return (
    <div className="ta-onb-field" data-testid="referral-preview-onboarding">
      <label htmlFor={fieldId} className="ta-field-label">{t('referralPreview.optionalCode')}</label>
      <div className="flex items-center gap-2">
        <input id={fieldId} className="ta-input min-w-0 flex-1" autoComplete="off"
          value={draft} onChange={event => change(event.target.value)} disabled={busy}
          placeholder={t('referralPreview.placeholder')} aria-describedby={`${fieldId}-note`} />
        {!claimOnContinue && <Button size="sm" disabled={!data || busy || !draft.trim()} onClick={() => { void submit() }}>
          {t(busy ? 'referrals.confirming' : 'referrals.confirm')}
        </Button>}
      </div>
      <p id={`${fieldId}-note`} className="m-0 text-left text-[length:var(--font-caption)] text-[var(--muted-fg)]"
        role={status || failed ? 'alert' : undefined}>
        {t(referralClaimNote(status, failed, !!claimOnContinue))}
      </p>
      {failed && <Button variant="ghost" size="sm" onClick={reload}>{t('referrals.retry')}</Button>}
    </div>
  )
}

function useReferralClaim(userId: string) {
  const [initialDraft] = useState(() => {
    try { return pendingPersonalReferral(userId) }
    catch { return '' }
  })
  const [{ text: draft }, setDraft] = useViewState(referralDraftOf(userId), { text: initialDraft })
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const change = (value: string) => {
    setStatus(null)
    try { setDraft({ text: value }) }
    catch { setStatus('storage_error') }
  }
  const submit = async (): Promise<boolean> => {
    const code = parseReferralLink(draft) ?? normalizeReferralCode(draft)
    if (!code) { setStatus('invalid_code'); return false }
    setBusy(true)
    try {
      const result = await claimMyReferral(userId, code)
      setStatus(result)
      if (result !== 'attributed' && result !== 'already_attributed') return false
      try { clearPersonalReferral(userId); clearViewState(referralDraftOf(userId)) }
      catch { /* The confirmed server source remains authoritative. */ }
      refreshReferralReadings(userId)
      return true
    } catch { setStatus('unavailable'); return false }
    finally { setBusy(false) }
  }
  return { draft, busy, status, change, submit }
}

function referralClaimNote(status: string | null, failed: boolean, claimOnContinue: boolean): string {
  if (status) return `referrals.status.${status}`
  if (failed) return 'referrals.unavailable'
  return claimOnContinue ? 'referrals.continueNote' : 'referrals.optionalNote'
}
