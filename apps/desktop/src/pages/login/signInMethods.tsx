import type { ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import type { InstallationCapability } from '@gugu/core/cloud/optionalServices'
import { authService, type AuthResult, type LoginOtpResult } from '../../lib/auth'
import { requestPhoneOtp, verifyPhoneOtp } from '../../lib/phoneAuth'
import { isMainlandMobile, spacedPhone } from '../../lib/phoneNumber'
import type { LoginOtpIntent } from '../../lib/loginOtpTransport'
import { AuthEmailField } from './AuthEmailField'
import { AuthPhoneField } from './AuthPhoneField'

/** A way to sign in by a code: what is typed, where the code goes and how it is checked. Everything else is the page's. */
export interface SignInMethod {
  id: 'email' | 'phone'
  /** Offered only where the server declares this. */
  requires?: InstallationCapability
  fieldId: string
  Field: ComponentType<{ value: string; onChange: (value: string) => void }>
  /** What was typed, as what the code is sent to; or what is wrong with it, as a key of the `main` catalog. */
  read(value: string, form: HTMLFormElement): { to: string } | { problem: 'auth.emailRequired' | 'auth.invalidEmail' | 'auth.emailMissingAt' | 'auth.phone.invalid' }
  send(to: string, intent?: LoginOtpIntent): Promise<LoginOtpResult>
  verify(to: string, code: string): Promise<AuthResult>
  /** `to` as a person reads it. */
  shown(to: string): string
  /** Keys of the `main` catalog: the button that turns to this way, the one that corrects what was typed, a wrong code. */
  choose: 'auth.phone.useEmail' | 'auth.phone.usePhone'
  change: 'auth.changeEmail' | 'auth.phone.change'
  checkDigits: 'auth.otpCheckDigits' | 'auth.phone.checkDigits'
}

function PhoneField(props: { value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation('main')
  return <>
    <AuthPhoneField {...props} />
    {/* Signing in by phone first would open a second, empty account for someone who has one by email. */}
    <p className="gugu-auth-hint">{t('auth.phone.linkHint')}</p>
  </>
}

export const SIGN_IN_METHODS: readonly SignInMethod[] = [
  {
    id: 'email',
    fieldId: 'gugu-auth-email',
    Field: AuthEmailField,
    read(value, form) {
      const to = value.trim()
      if (!to) return { problem: 'auth.emailRequired' }
      // Keep the validation error in the app language and out of the browser's popup.
      if (!form.checkValidity()) return { problem: to.includes('@') ? 'auth.invalidEmail' : 'auth.emailMissingAt' }
      return { to }
    },
    send: (to, intent) => intent ? authService.requestLoginOtp(to, intent) : authService.requestLoginOtp(to),
    verify: (to, code) => authService.verifyLoginOtp(to, code),
    shown: to => to,
    choose: 'auth.phone.useEmail',
    change: 'auth.changeEmail',
    checkDigits: 'auth.otpCheckDigits',
  },
  {
    id: 'phone',
    requires: 'phone_sign_in',
    fieldId: 'gugu-auth-phone',
    Field: PhoneField,
    read: to => isMainlandMobile(to) ? { to } : { problem: 'auth.phone.invalid' },
    send: to => requestPhoneOtp(to),
    verify: verifyPhoneOtp,
    shown: spacedPhone,
    choose: 'auth.phone.usePhone',
    change: 'auth.phone.change',
    checkDigits: 'auth.phone.checkDigits',
  },
]
