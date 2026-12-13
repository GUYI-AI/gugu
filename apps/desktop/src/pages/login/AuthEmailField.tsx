import { useTranslation } from 'react-i18next'

export function AuthEmailField({ value, onChange, disabled, label }: {
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  label?: string
}) {
  const { t } = useTranslation('main')
  return <>
    <label htmlFor="gugu-auth-email" className="gugu-auth-label">{label ?? t('auth.emailLabel')}</label>
    <input id="gugu-auth-email" className="gugu-auth-input" type="email" inputMode="email" autoComplete="email"
      value={value} placeholder={t('auth.emailPlaceholder')} disabled={disabled} onChange={event => onChange(event.target.value)} />
  </>
}
