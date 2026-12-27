import { useState } from 'react'
import { authService, type AuthResult } from '../../lib/auth'
import { requestPhoneOtp, verifyPhoneOtp } from '../../lib/phoneAuth'
import { isMainlandMobile, spacedPhone } from '../../lib/phoneNumber'
import { useCapability } from '../../lib/installationCapabilities'

/** Where the code goes: an email, or where the server declares phone sign-in, a mainland mobile number. */
export function useSignInAddress({ needsConsent, ownServer }: { needsConsent: boolean; ownServer: boolean }) {
  // A phone account is made by its first code, so where signing up asks for consent there is no phone way yet; and a
  // server whose address is being joined has not said what it offers.
  const phoneOffered = useCapability('phone_sign_in') && !needsConsent && !ownServer
  const [method, setMethod] = useState<'email' | 'phone'>('email')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const byPhone = phoneOffered && method === 'phone'
  return {
    byPhone, offersPhone: phoneOffered, email, phone, setEmail, setPhone,
    value: byPhone ? phone : email,
    fieldId: byPhone ? 'gugu-auth-phone' : 'gugu-auth-email',
    otherFieldId: byPhone ? 'gugu-auth-email' : 'gugu-auth-phone',
    /** Sends a code to a number; an email goes the default way. */
    request: byPhone ? requestPhoneOtp : undefined,
    verify: (code: string): Promise<AuthResult> => byPhone ? verifyPhoneOtp(phone, code) : authService.verifyLoginOtp(email, code),
    shown: (sent: string) => byPhone ? spacedPhone(sent) : sent,
    /** What is wrong with what was typed, as a key of the `main` catalog. */
    problem(form: HTMLFormElement) {
      if (byPhone) return isMainlandMobile(phone) ? null : 'auth.phone.invalid' as const
      const address = email.trim()
      if (!address) return 'auth.emailRequired' as const
      // Keep the validation error in the app language and out of the browser's popup.
      if (!form.checkValidity()) return address.includes('@') ? 'auth.invalidEmail' as const : 'auth.emailMissingAt' as const
      return null
    },
    toggle: () => setMethod(byPhone ? 'email' : 'phone'),
    clear: () => { setEmail(''); setPhone('') },
  }
}
export type SignInAddress = ReturnType<typeof useSignInAddress>
