import { useState, useLayoutEffect, useSyncExternalStore, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { publicAssetPath } from '@gugu/core/shared/ui/publicAssets'
import { Trans, useTranslation } from 'react-i18next'
import { authService } from '../lib/auth'
import { sessionCoordinator } from '../lib/sessionCoordinator'
import { googleLogin } from '../lib/googleLogin'
import { googleProviderEnabled } from '../lib/authProviderSettings'
import { useReplica } from '../lib/replica'
import { Button } from '@/components/ui/Button'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion'
import { AuthBrandMotion } from './login/AuthBrandMotion'
import { GoogleMark } from './login/GoogleMark'
import { retainStartupMotion } from '../lib/startup-motion'
import { loginOtpRequestPending, subscribeLoginOtpRequests } from '../lib/loginOtpTransport'
import { formatOtpSentTime, useLoginOtpSend } from './login/useLoginOtpSend'
import { LoginError } from './login/LoginError'
import { SignupConsentStep } from './login/SignupConsentStep'
import { signupConsentAdapter } from './login/signupConsentRuntime'
import { validSignupConsent, type SignupConsent } from '@/lib/signupConsent'
import type { LoginOtpIntent } from '@/lib/loginOtpTransport'
import './login/login.css'
import { TeamAuthPane } from '@/features/team/TeamAuthPane'
import { teamInvitation } from '@/features/team/invitation'

const APP_LOGO_URL = publicAssetPath('/assets/app/gugu-icon-512.png')
type Step = 'email' | 'otp'
function stepMotion(reduceMotion: boolean, enterFrom: number) {
  if (reduceMotion) return { initial: false as const, animate: { opacity: 1, x: 0 }, transition: { duration: 0 } }
  return { initial: { opacity: 0, x: enterFrom }, animate: { opacity: 1, x: 0 },
    transition: { duration: 0.15, ease: 'easeOut' as const } }
}
function PrimaryButton({ disabled, loading, label }: { disabled: boolean; loading: boolean; label: string }) {
  return <Button type="submit" variant="primary" size="xl" disabled={disabled} className="gugu-auth-submit">
    {loading ? <LoadingIndicator size="inline" ariaLabel={label} /> : label}
  </Button>
}

export function LoginPage() {
  const { t, i18n } = useTranslation('main')
  const { t: tTeam } = useTranslation('team')
  const invitation = useSyncExternalStore(teamInvitation.subscribe, teamInvitation.getSnapshot)
  const [teamMode, setTeamMode] = useState(false)
  const providers = useReplica(googleProviderEnabled, googleLogin.available ? [] : null)
  // null = not known yet (the sign-in methods draw a placeholder). An unreadable answer hides the Google button.
  const googleEnabled = !googleLogin.available ? false : providers.state === 'unknown' ? null : providers.state === 'value' && providers.value
  const [step, setStep] = useState<Step>('email')
  const [email, setEmail] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [error, setError] = useState('')
  const [submitFailed, setSubmitFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [registering, setRegistering] = useState(false)
  const [consent, setConsent] = useState<SignupConsent>()
  const language = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'zh'
  const consentLanguage = consent?.document_version.endsWith('-en') ? 'en' : 'zh'
  const confirmedConsent = validSignupConsent(consent)
    && consent.document_version === signupConsentAdapter.documentVersion(consentLanguage) ? consent : undefined
  const otpIntent: LoginOtpIntent | undefined = !signupConsentAdapter.enabled ? undefined
    : registering && confirmedConsent ? { kind: 'signup', consent: confirmedConsent } : { kind: 'login' }
  const otpSend = useLoginOtpSend()
  const otpRequestPending = useSyncExternalStore(subscribeLoginOtpRequests, loginOtpRequestPending)
  const verifying = useRef(false)
  const reduceMotion = usePrefersReducedMotion()
  const google = useSyncExternalStore(googleLogin.subscribe, googleLogin.getSnapshot)
  const showTeam = teamMode || (invitation.pending && !google.busy && !loading && !otpRequestPending)
  const showConsent = !showTeam && signupConsentAdapter.enabled && registering && !confirmedConsent
  useLayoutEffect(() => googleEnabled === null ? retainStartupMotion() : undefined, [googleEnabled])

  const handleRequestOtp = (e: React.FormEvent) => {
    e.preventDefault()
    if (google.busy || loading || showConsent) return
    const address = email.trim()
    if (!address) { setError(t('auth.emailRequired')); return }
    const input = (e.currentTarget as HTMLFormElement).querySelector<HTMLInputElement>('input[type="email"]')
    // The form is noValidate: the browser's own bubble speaks the OS language and covers the button, so the check is ours.
    if (!input?.checkValidity()) { setError(t(address.includes('@') ? 'auth.invalidEmail' : 'auth.emailMissingAt')); return }
    setEmail(address)
    setStep('otp')
    setError('')
    setSubmitFailed(false)
    void otpSend.send(address, otpIntent)
  }

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault()
    if (google.busy || otpSend.phase !== 'sent' || otpCode.length !== 6 || verifying.current) return
    verifying.current = true
    setLoading(true)
    setSubmitFailed(false)
    const attempt = sessionCoordinator.beginInteractiveLogin()
    const result = await authService.verifyLoginOtp(email, otpCode)
    if (result.success && result.session) await sessionCoordinator.acceptInteractiveSession(attempt, result.session)
    verifying.current = false
    setLoading(false)
    if (!result.success) {
      // Within the resend wait the code cannot have expired yet, and the resend button is still greyed out:
      // asking for a new code there points at a control that does not work.
      setError(result.otpRejected && otpSend.sentAt ? t('auth.otpRejectedNewest', { time: formatOtpSentTime(otpSend.sentAt) }) : result.error ?? t('auth.verifyFailed'))
      setSubmitFailed(true)
    }
  }

  const handleChangeEmail = () => {
    otpSend.reset()
    setStep('email')
    setOtpCode('')
    setError('')
    setSubmitFailed(false)
  }

  const handleResendOtp = () => {
    if (showConsent || loading || google.busy || otpSend.phase === 'sending' || otpSend.countdown > 0) return
    setError('')
    setSubmitFailed(false)
    void otpSend.send(email, otpIntent)
  }

  return <main className="gugu-auth-page">
    <section className="gugu-auth-shell" aria-labelledby={!showTeam && googleEnabled === null ? undefined : showConsent ? 'gugu-signup-consent-title' : 'gugu-auth-title'} aria-busy={!showTeam && googleEnabled === null}>
      <aside className="gugu-auth-brand" aria-label={t('brand.name')}>
        <AuthBrandMotion />
        <div className="gugu-auth-brand-copy">
          <p className="gugu-auth-brand-line"><Trans i18nKey="auth.headline" ns="main" components={{ break: <br /> }} /></p>
          <p className="gugu-auth-brand-sub">{t('auth.brandSubtitle')}</p>
        </div>
      </aside>
      <div className={`gugu-auth-pane${showConsent ? ' gugu-signup-consent-pane' : ''}`}>{showTeam ? <TeamAuthPane key={invitation.version} googleEnabled={googleEnabled === true}
        invitationLink={teamInvitation.readLink()} onPersonal={() => { teamInvitation.clear(); setTeamMode(false) }} />
        : googleEnabled === null ? <div className="gugu-auth-placeholder" role="status" aria-label={t('auth.loadingMethods')} /> : showConsent ? <SignupConsentStep key={language} language={language} adapter={signupConsentAdapter}
        onAccepted={confirmed => { setConsent(confirmed); setStep('email'); setEmail(''); setOtpCode(''); otpSend.reset() }}
        onBack={() => { setRegistering(false); setConsent(undefined); setStep('email'); setEmail(''); setOtpCode(''); setError(''); otpSend.reset() }} /> : <div className="gugu-auth-login">
        <header className="gugu-auth-heading">
          <img className="gugu-auth-logo" src={APP_LOGO_URL} alt={t('brand.name')} draggable={false} />
          <h1 id="gugu-auth-title">{t('auth.welcome')}</h1>
          <p>{t('auth.subtitle')}</p>
        </header>
        <AnimatePresence initial={false}>
          {step === 'email' && <motion.form key="email" {...stepMotion(reduceMotion, -10)} onSubmit={handleRequestOtp} noValidate className="gugu-auth-form">
            {!registering && googleLogin.available && (googleEnabled || (google.busy && google.phase !== 'failed')) && <Button type="button" variant="secondary" size="xl" className="gugu-auth-google"
                disabled={loading || otpRequestPending || google.phase === 'restoring' || google.phase === 'accepting' || (google.busy && google.phase === 'failed')}
                onClick={() => { setError(''); void (google.busy ? googleLogin.cancel() : googleLogin.start()) }}>
                <GoogleMark />{t(google.busy && google.phase !== 'failed' ? 'auth.google.cancel' : 'auth.google.signIn')}
            </Button>}
            {google.busy && google.phase !== 'failed' && <p role="status" className="gugu-auth-status">{t(google.phase === 'authorizing' ? 'auth.google.waiting' : 'auth.google.exchanging')}</p>}
            {/* 用户自己退出(取消键、Google 页上取消、关掉授权浏览器)只是回到原样,❌ 报错。 */}
            {google.failure && google.failure !== 'cancelled' && <LoginError message={t(`auth.google.${google.failure}`)} />}
            {google.notice && <LoginError message={t('auth.google.staleCallback')} />}
            {!registering && googleLogin.available && googleEnabled && <div className="gugu-auth-divider">{t('auth.or')}</div>}
            <label htmlFor="gugu-auth-email" className="gugu-auth-label">{t('auth.emailLabel')}</label>
            <input id="gugu-auth-email" className="gugu-auth-input" type="email" inputMode="email" autoComplete="email"
              value={email} placeholder={t('auth.emailPlaceholder')}
              onChange={(event) => { setEmail(event.target.value); setError(''); setSubmitFailed(false) }} />
            {error && <LoginError message={error} />}
            <PrimaryButton disabled={loading || google.busy || !email} loading={loading} label={t(submitFailed ? 'auth.retry' : 'auth.continue')} />
          </motion.form>}
          {step === 'otp' && <motion.form key="otp" {...stepMotion(reduceMotion, 10)} onSubmit={handleVerifyOtp} className="gugu-auth-form">
            <p role="status" aria-live="polite" className="gugu-auth-instructions">
              {t(otpSend.phase === 'sending' ? 'auth.otpSending' : otpSend.phase === 'sent' ? 'auth.otpSent' : 'auth.otpNotSent', { email: otpSend.email })}
              {otpSend.phase === 'sent' && otpSend.sentAt ? ` ${t('auth.otpNewestOnly', { time: formatOtpSentTime(otpSend.sentAt) })}` : null}
            </p>
            <label htmlFor="gugu-auth-otp" className="gugu-auth-label">{t('auth.otpLabel')}</label>
            <input id="gugu-auth-otp" className="gugu-auth-input gugu-auth-otp" type="text" inputMode="numeric" maxLength={6}
              value={otpCode} autoComplete="one-time-code" placeholder={t('auth.otpPlaceholder')}
              onChange={(event) => { setOtpCode(event.target.value.replace(/\D/g, '').slice(0, 6)); setError(''); setSubmitFailed(false) }} />
            {(otpSend.error || error) && <LoginError message={otpSend.error || error} />}
            <PrimaryButton disabled={otpSend.phase !== 'sent' || otpCode.length !== 6 || loading || google.busy} loading={loading} label={t(submitFailed ? 'auth.retry' : 'auth.login')} />
            <div className="gugu-auth-actions">
              <Button type="button" variant="ghost" size="md" disabled={loading} onClick={handleChangeEmail}>{t('auth.changeEmail')}</Button>
              <Button type="button" variant="ghost" size="md" disabled={loading || google.busy || otpSend.phase === 'sending' || otpSend.countdown > 0} onClick={handleResendOtp}>
                {otpSend.countdown > 0 ? t('auth.resendCountdown', { seconds: otpSend.countdown }) : t('auth.resend')}
              </Button>
            </div>
          </motion.form>}
        </AnimatePresence>
        {signupConsentAdapter.enabled && !registering && step === 'email' && <div className="gugu-signup-consent-entry">
          <Button type="button" variant="ghost" size="sm" disabled={loading || google.busy || otpRequestPending} onClick={() => {
            otpSend.reset(); setEmail(''); setOtpCode(''); setError(''); setConsent(undefined); setRegistering(true)
          }}>{t('auth.signup.start')}</Button>
        </div>}
        {registering && step === 'email' && <div className="gugu-signup-consent-entry">
          <Button type="button" variant="ghost" size="sm" disabled={loading || otpRequestPending} onClick={() => {
            otpSend.reset(); setRegistering(false); setConsent(undefined); setEmail(''); setOtpCode(''); setError('')
          }}>{t('auth.signup.back')}</Button>
        </div>}
        <p className="gugu-auth-legal"><Trans i18nKey="auth.legal" ns="main" components={{
          terms: <a href="https://gugu.nextmind.space/zh/terms.html" target="_blank" rel="noreferrer" />,
          privacy: <a href="https://gugu.nextmind.space/zh/privacy.html" target="_blank" rel="noreferrer" />,
        }} /></p>
        {invitation.invalid && <p role="alert" className="gugu-auth-error">{tTeam('invitationInvalid')}</p>}
        {invitation.pending && (google.busy || loading || otpRequestPending) && <p role="status" className="gugu-auth-status">{tTeam('finishCurrentLogin')}</p>}
        <div className="gg-team-login-link"><Button variant="ghost" size="sm" disabled={loading || google.busy || otpRequestPending} onClick={() => setTeamMode(true)}>{tTeam('loginEntry')}</Button></div>
      </div>}</div>
    </section>
    <div className="gugu-auth-window-drag" aria-hidden="true" />
  </main>
}
