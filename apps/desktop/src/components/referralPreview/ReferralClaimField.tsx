import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { normalizeReferralCode, parseReferralLink } from '@gugu/core/shared/referralLink'
import { claimMyReferral } from '@/lib/referrals'
import { refreshReferralReadings } from '@/lib/referralReplicas'
import { clearPersonalReferral, pendingPersonalReferral } from '@/lib/referralPending'
import { Button } from '../ui/Button'
import { useReferral } from './useReferral'
import { clearViewState, takeLegacyLocalStorage, useViewState, writeViewState, type ViewPanel } from '@/lib/viewStateTable'
import { useMobileShell } from '@/hooks/useMobileShell'
import { ReadFailedLine } from '@/components/ui/ReadFailedLine'

const referralDraftOf = (userId: string): ViewPanel => ({ conversation: 'account:referral', panel: 'draft', account: userId })
for (const prefix of ['gugu:referral-entry-review:', 'gugu:referral-code:']) {
  takeLegacyLocalStorage(key => key.startsWith(prefix), (key, text) => {
    if (text) writeViewState(referralDraftOf(key.slice(prefix.length)), { text })
  })
}

/** Confirms a typed source on the owner's own action. */
export function ReferralClaimField({ userId }: { userId: string }) {
  const fieldId = useId()
  const { t } = useTranslation('main')
  const { data, failed, reload } = useReferral(userId)
  const onPhone = useMobileShell()
  const [initialDraft] = useState(() => {
    try { return pendingPersonalReferral(userId) } catch { return '' }
  })
  const [{ text: draft }, setDraft] = useViewState(referralDraftOf(userId), { text: initialDraft })
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const change = (value: string) => {
    setStatus(null)
    try { setDraft({ text: value }) }
    catch { setStatus('storage_error') }
  }
  const submit = async () => {
    const code = parseReferralLink(draft) ?? normalizeReferralCode(draft)
    if (!code) { setStatus('invalid_code'); return }
    setBusy(true)
    try {
      const result = await claimMyReferral(userId, code)
      setStatus(result)
      if (result !== 'attributed' && result !== 'already_attributed') return
      try { clearPersonalReferral(userId); clearViewState(referralDraftOf(userId)) }
      catch { /* The confirmed server source remains authoritative. */ }
      refreshReferralReadings(userId)
    } catch { setStatus('unavailable') }
    finally { setBusy(false) }
  }
  if (data?.attribution) return <p role="status" className="m-0 text-[var(--muted-fg)]">{t('referrals.confirmedSource', { code: data.attribution.code })}</p>
  if (data && !data.claim_available) return <p className="m-0 text-[var(--muted-fg)]">{t('referrals.claimUnavailable')}</p>
  return (
    <div className="ta-onb-field" data-testid="referral-preview-onboarding">
      <label htmlFor={fieldId} className="ta-field-label">{t('referralPreview.optionalCode')}</label>
      <div className="flex items-center gap-2">
        <input id={fieldId} className="ta-input min-w-0 flex-1" autoComplete="off"
          value={draft} onChange={event => change(event.target.value)} disabled={busy}
          placeholder={t('referralPreview.placeholder')} aria-describedby={`${fieldId}-note`} />
        <Button size="sm" disabled={!data || busy || !draft.trim()} onClick={() => { void submit() }}>
          {t(busy ? 'referrals.confirming' : 'referrals.confirm')}
        </Button>
      </div>
      {status || !failed || onPhone ? <p id={`${fieldId}-note`} className="m-0 text-left text-[length:var(--font-caption)] text-[var(--muted-fg)]"
        role={status || failed ? 'alert' : undefined}>
        {t(status ? `referrals.status.${status}` : failed ? 'referrals.unavailable' : 'referrals.optionalNote')}
      </p> : null}
      {failed && <ReadFailedLine phone={<Button variant="ghost" size="sm" onClick={reload}>{t('referrals.retry')}</Button>} message={t('referrals.unavailable')} onRetry={reload} />}
    </div>
  )
}
