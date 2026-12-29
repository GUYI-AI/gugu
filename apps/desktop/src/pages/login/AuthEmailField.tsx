import { useTranslation } from 'react-i18next'

/** `hideLabel`: the one field of its step, which the placeholder already names. */
export function AuthEmailField({ value, onChange, disabled, label, hideLabel }: {
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  label?: string
  hideLabel?: boolean
}) {
  const { t } = useTranslation('main')
  const name = label ?? t('auth.emailLabel')
  return <>
    {!hideLabel && <label htmlFor="gugu-auth-email" className="gugu-auth-label">{name}</label>}
    <input id="gugu-auth-email" className="gugu-auth-input" type="email" inputMode="email" autoComplete="email"
      value={value} aria-label={hideLabel ? name : undefined} placeholder={t('auth.emailPlaceholder')} disabled={disabled} onChange={event => onChange(event.target.value)} />
  </>
}
