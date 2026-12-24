import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { CnAgreeCheck } from '@/components/CnAgreeCheck'
import { HelpImproveCheck } from '@/components/HelpImprove'
import { cnConsentChecked, useCnConsentChecked } from '@/lib/account/cnConsent'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion'
import { isMainlandMobile, phoneDigits, spacedPhone } from '../../lib/phoneNumber'
import { requestPhoneOtp, verifyPhoneOtp } from '../../lib/phoneAuth'
import { completeCodeSignIn } from './completeCodeSignIn'
import { LoginError } from './LoginError'
import { stepMotion } from './stepMotion'
import { useLoginOtpSend } from './useLoginOtpSend'

/** The China edition's sign-in: a mainland mobile number, then the code sent to it. `expired`: why the person is here. */
export function PhoneLogin({ expired }: { expired?: string }) {
  const { t } = useTranslation('main')
  const [step, setStep] = useState<'phone' | 'otp'>('phone')
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const sms = useLoginOtpSend(requestPhoneOtp)
  const reduceMotion = usePrefersReducedMotion()
  const otp = useRef<HTMLInputElement>(null)
  const verifying = useRef(false)
  const askingPhone = step === 'phone'
  const sending = sms.phase === 'sending'
  useEffect(() => { if (step === 'otp') otp.current?.focus() }, [step])
  // Ticking the box answers the message that asked for it.
  const agreed = useCnConsentChecked()
  useEffect(() => { if (agreed) setError('') }, [agreed])

  const send = () => sms.send(phone).then(settled => { if (settled?.phase === 'sent') setStep('otp') })
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (askingPhone) {
      if (sending) return
      if (!isMainlandMobile(phone)) { setError(t('auth.phone.invalid')); return }
      if (!cnConsentChecked()) { setError(t('auth.phone.agreeFirst')); return }
      setError('')
      void send()
      return
    }
    if (code.length !== 6 || verifying.current) return
    verifying.current = true
    setLoading(true)
    setError('')
    try {
      const failure = await completeCodeSignIn(t, () => verifyPhoneOtp(phone, code))
      if (failure) { setError(failure.error!); otp.current?.select() }
    } finally {
      verifying.current = false
      setLoading(false)
    }
  }
  // The number is there to be corrected. It takes the caret inside this click, so the phone keyboard stays up.
  const changePhone = () => {
    flushSync(() => { sms.reset(); setStep('phone'); setCode(''); setError('') })
    document.getElementById('gugu-auth-phone')?.focus()
  }
  const resend = () => { setError(''); void sms.send(phone) }
  const shownError = error || sms.error || (askingPhone ? expired : '')
  const primary = askingPhone ? t('auth.phone.sendCode') : t('auth.login')
  const busy = askingPhone ? sending : loading
  // A long refusal is told in the message above; the button only counts down the minute between two sends.
  const resendLabel = sms.countdown > 0 && sms.countdown <= 60 ? t('auth.resendCountdown', { seconds: sms.countdown }) : t('auth.resend')

  return <>
    <AnimatePresence initial={false}>
      <motion.form key={step} {...stepMotion(reduceMotion, askingPhone ? -10 : 10)} onSubmit={submit} noValidate
        data-step={askingPhone ? 'email' : 'otp'} className="gugu-auth-form">
        {askingPhone ? <>
          <label htmlFor="gugu-auth-phone" className="gugu-auth-label">{t('auth.phone.label')}</label>
          <div className="gugu-auth-phone">
            <span aria-hidden="true">+86</span>
            <input id="gugu-auth-phone" className="gugu-auth-input" type="tel" inputMode="numeric" autoComplete="tel-national"
              value={spacedPhone(phone)} placeholder={t('auth.phone.placeholder')}
              onChange={event => { setPhone(phoneDigits(event.target.value)); setError(''); sms.reset() }} />
          </div>
        </> : <>
          <p role="status" className="gugu-auth-instructions">{t('auth.phone.sentTo', { phone: spacedPhone(phone) })}</p>
          <label htmlFor="gugu-auth-otp" className="gugu-auth-label">{t('auth.otpLabel')}</label>
          <input ref={otp} id="gugu-auth-otp" className="gugu-auth-input gugu-auth-otp" type="text" inputMode="numeric" maxLength={6}
            value={code} autoComplete="one-time-code" placeholder={t('auth.otpPlaceholder')}
            onChange={event => { setCode(event.target.value.replace(/\D/g, '').slice(0, 6)); setError('') }} />
        </>}
        {shownError && <LoginError message={shownError} />}
        <Button type="submit" variant="primary" size="xl" className="gugu-auth-submit"
          disabled={busy || (askingPhone ? phone.length !== 11 : code.length !== 6)}>
          {busy ? <LoadingIndicator size="inline" ariaLabel={primary} /> : primary}
        </Button>
        {!askingPhone && <div className="gugu-auth-actions">
          <Button type="button" variant="ghost" size="md" disabled={loading} onClick={changePhone}>{t('auth.phone.change')}</Button>
          <Button type="button" variant="ghost" size="md" disabled={loading || sending || sms.countdown > 0} onClick={resend}>{resendLabel}</Button>
        </div>}
      </motion.form>
    </AnimatePresence>
    {askingPhone && <>
      <CnAgreeCheck disabled={sending} />
      <HelpImproveCheck />
    </>}
  </>
}
