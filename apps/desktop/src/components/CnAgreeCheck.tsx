import { Trans } from 'react-i18next'
import { sitePage } from '@gugu/core/shared/siteOrigin'
import { setCnConsentChecked, useCnConsentChecked } from '@/lib/account/cnConsent'
import './cn-agree-check.css'

/** The mainland China edition's one box for "18 or over, and I agree". Its state is `lib/account/cnConsent`. */
export function CnAgreeCheck({ disabled }: { disabled?: boolean }) {
  const checked = useCnConsentChecked()
  return (
    <label className="gugu-cn-agree">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={event => setCnConsentChecked(event.target.checked)}
        data-testid="cn-agree-check" />
      <span>
        <Trans i18nKey="auth.cnAgree" ns="main" components={{
          terms: <a href={sitePage('zh/terms.html') ?? undefined} target="_blank" rel="noreferrer" />,
          privacy: <a href={sitePage('zh/privacy.html') ?? undefined} target="_blank" rel="noreferrer" />,
        }} />
      </span>
    </label>
  )
}
