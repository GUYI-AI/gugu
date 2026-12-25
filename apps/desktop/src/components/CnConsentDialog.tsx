import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { User } from '@supabase/supabase-js'
import { CnAgreeCheck } from '@/components/CnAgreeCheck'
import { AskSheet, AskText } from '@/components/ui/Ask'
import { Button } from '@/components/ui/Button'
import { recordCnConsent, setCnConsentChecked, useCnConsentChecked, useCnConsentNeeded, useCnConsentPage } from '@/lib/account/cnConsent'

/**
 * Mainland China edition: asks someone already signed in whose account has not agreed to the current terms.
 * It is the sign-in page's box in a dialog; the only other way out is signing out.
 */
export function CnConsentDialog({ user, onSignOut }: { user: User; onSignOut(): void }) {
  const { t } = useTranslation('main')
  useCnConsentPage()
  const needed = useCnConsentNeeded(user)
  const checked = useCnConsentChecked()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  // Kept up while the write is out, so a failed one is said here.
  if (!needed && !saving) return null
  const agree = (event: React.FormEvent) => {
    event.preventDefault()
    if (!checked || saving) return
    setSaving(true)
    setFailed(false)
    recordCnConsent(user)
      .catch(() => { setCnConsentChecked(true); setFailed(true) })
      .finally(() => setSaving(false))
  }
  return (
    <AskSheet title={t('auth.cnConsent.title')} onClose={() => {}} onEscape={() => true} closeOnBackdrop={false} onSubmit={agree} focusFrame
      testId="cn-consent-dialog"
      actions={<>
        <Button type="button" disabled={saving} onClick={onSignOut}>{t('auth.cnConsent.signOut')}</Button>
        <Button type="submit" variant="primary" disabled={!checked || saving}>{t('auth.cnConsent.agree')}</Button>
      </>}>
      <CnAgreeCheck disabled={saving} />
      {failed && <AskText tone="danger">{t('auth.cnConsent.failed')}</AskText>}
    </AskSheet>
  )
}
