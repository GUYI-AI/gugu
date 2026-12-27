import { useTranslation } from 'react-i18next'
import { AuthEmailField } from './AuthEmailField'
import { AuthPhoneField } from './AuthPhoneField'
import type { SignInAddress } from './useSignInAddress'

export function AuthAddressField({ address, onEdit }: { address: SignInAddress; onEdit: () => void }) {
  const { t } = useTranslation('main')
  if (!address.byPhone) return <AuthEmailField value={address.email} onChange={value => { address.setEmail(value); onEdit() }} />
  return <>
    <AuthPhoneField value={address.phone} onChange={value => { address.setPhone(value); onEdit() }} />
    {/* Signing in by phone first would open a second, empty account for someone who has one by email. */}
    <p className="gugu-auth-hint">{t('auth.phone.linkHint')}</p>
  </>
}
