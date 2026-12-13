import { useTranslation } from 'react-i18next'

export function AuthDivider() {
  const { t } = useTranslation('main')
  return <div className="gugu-auth-divider">{t('auth.or')}</div>
}
