import { useEffect, useState, useSyncExternalStore, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { publicAssetPath } from '@gugu/core/shared/ui/publicAssets'
import { Trans, useTranslation } from 'react-i18next'
import { authService } from '../lib/auth'
import { sessionCoordinator } from '../lib/sessionCoordinator'
import { googleLogin } from '../lib/googleLogin'
import { Button } from '@/components/ui/Button'
import loginIllustration from '@/assets/illustrations/buddy-48.svg'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion'
import { AuthBrandMotion } from './login/AuthBrandMotion'
import { GoogleMark } from './login/GoogleMark'
import { AuthDivider } from './login/AuthDivider'
import { AuthEmailField } from './login/AuthEmailField'
import { AuthAccountLink } from './login/AuthAccountLink'
import { HelpImproveCheck } from '@/components/HelpImprove'
import { loginOtpRequestPending, subscribeLoginOtpRequests, type LoginOtpIntent } from '../lib/loginOtpTransport'
import { useLoginOtpSend } from './login/useLoginOtpSend'
import { LoginError } from './login/LoginError'
import { SignupConsentStep } from './login/SignupConsentStep'
import { signupConsentAdapter } from './login/signupConsentRuntime'
import { validSignupConsent, type SignupConsent } from '@/lib/signupConsent'
import './login/login.css'
import { TeamAuthPane } from '@/features/team/TeamAuthPane'
import { teamInvitation } from '@/features/team/invitation'
import { useCapabilityAnswer } from '@/lib/installationCapabilities'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useAuth } from '@/store/auth'
import { usePhoneViewport } from '@/mobile/usePhoneViewport'
import { sitePage } from '@gugu/core/shared/siteOrigin'

/** The terms and privacy pages live on the build's site; a build without one (a community backend) shows no legal line. */
const legalTerms = sitePage('zh/terms.html'), legalPrivacy = sitePage('zh/privacy.html')
const legal = legalTerms && legalPrivacy ? { terms: legalTerms, privacy: legalPrivacy } : null

const APP_LOGO_URL = publicAssetPath('/assets/app/gugu-icon-512.png')
function LoginBrandMark({ mobile, label }: { mobile: boolean; label: string }) {
  if (mobile) return <img src={loginIllustration} alt="" className="gugu-auth-phone-illustration" draggable={false} />
  return <img className="gugu-auth-logo" src={APP_LOGO_URL} alt={label} draggable={false} />
}

function stepMotion(reduceMotion: boolean, enterFrom: number) {
  return { initial: reduceMotion ? false as const : { opacity: 0, x: enterFrom }, animate: { opacity: 1, x: 0 },
    transition: reduceMotion ? { duration: 0 } : { duration: 0.15, ease: 'easeOut' as const } }
}
function PrimaryButton({ disabled, loading, label }: { disabled: boolean; loading: boolean; label: string }) {
  return <Button type="submit" variant="primary" size="xl" disabled={disabled} className="gugu-auth-submit">
    {loading ? <LoadingIndicator size="inline" ariaLabel={label} /> : label}
  </Button>
}
function loginFormError({ askingEmail, showExpiry, error, sendError, expiryMessage }: {
  askingEmail: boolean; showExpiry: boolean; error: string; sendError: string | null | undefined; expiryMessage: string
}) {
  if (!askingEmail) return sendError || error
  return error || (showExpiry ? expiryMessage : '')
}

function showPhoneLoginExpiry(mobile: boolean, status: string, registering: boolean) {
  return mobile && status === 'expired' && !registering
}

export function LoginPage() {
  const mobile = useMobileShell()
  const { status: authStatus } = useAuth()
  // The login page is outside the product's shell: it reads the keyboard itself (@@@phone-keyboard-inset).
  usePhoneViewport(mobile)
  const { t, i18n } = useTranslation('main')
  const { t: tTeam } = useTranslation('team')
  const invitation = useSyncExternalStore(teamInvitation.subscribe, teamInvitation.getSnapshot)
  const [teamMode, setTeamMode] = useState(false)
  const [step, setStep] = useState<'email' | 'otp'>('email')
  const [email, setEmail] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [error, setError] = useState('')
  const [submitFailed, setSubmitFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [registering, setRegistering] = useState(false)
  const [consent, setConsent] = useState<SignupConsent>()
  const confirmedConsent = validSignupConsent(consent) && consent.document_version ===
    signupConsentAdapter.documentVersion(consent.document_version.endsWith('-en') ? 'en' : 'zh') ? consent : undefined
  const needsConsent = signupConsentAdapter.enabled
  const otpSend = useLoginOtpSend()
  const sendOtp = (address: string) => {
    const intent: LoginOtpIntent | undefined = !needsConsent ? undefined
      : registering && confirmedConsent ? { kind: 'signup', consent: confirmedConsent } : { kind: 'login' }
    void otpSend.send(address, intent)
  }
  const otpRequestPending = useSyncExternalStore(subscribeLoginOtpRequests, loginOtpRequestPending)
  const otpInput = useRef<HTMLInputElement>(null)
  // Each sent code, first or resent, puts the caret in the code field.
  useEffect(() => { if (step === 'otp' && otpSend.phase === 'sent') otpInput.current?.focus() }, [step, otpSend.phase])
  const verifying = useRef(false)
  const reduceMotion = usePrefersReducedMotion()
  const google = useSyncExternalStore(googleLogin.subscribe, googleLogin.getSnapshot)
  const otpBlocked = google.busy || loading
  const loginInProgress = otpBlocked || otpRequestPending
  // Team sign-in exists only where the installation offers team organization; an invitation elsewhere says so.
  const teamOffered = useCapabilityAnswer('team_org')
  const showTeam = teamOffered === true && (teamMode || (invitation.pending && !loginInProgress))
  const showConsent = !showTeam && needsConsent && registering && !confirmedConsent

  const clearErrors = () => { setError(''); setSubmitFailed(false) }
  const handleRequestOtp = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (otpBlocked) return
    const address = email.trim()
    if (!address) { setError(t('auth.emailRequired')); return }
    // Keep the validation error in the app language and out of the browser's popup.
    if (!e.currentTarget.checkValidity()) { setError(t(address.includes('@') ? 'auth.invalidEmail' : 'auth.emailMissingAt')); return }
    setEmail(address)
    setStep('otp')
    clearErrors()
    sendOtp(address)
  }

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault()
    if (google.busy || otpSend.phase !== 'sent' || otpCode.length !== 6 || verifying.current) return
    verifying.current = true
    setLoading(true)
    setSubmitFailed(false)
    try {
      const attempt = sessionCoordinator.beginInteractiveLogin()
      const result = await authService.verifyLoginOtp(email, otpCode)
      let failure: string | undefined
      if (!result.success) {
        // While resend is disabled, ask the user to check the digits.
        failure = result.otpRejected && otpSend.countdown > 0 ? t('auth.otpCheckDigits') : result.error ?? t('auth.verifyFailed')
      } else if (result.session) {
        await sessionCoordinator.acceptInteractiveSession(attempt, result.session).catch(() => {
          // The coordinator already logs why the local save failed.
          failure = t('auth.sessionStorageFailed')
        })
      }
      if (failure === undefined) return
      setError(failure)
      setSubmitFailed(true)
    } finally {
      verifying.current = false
      setLoading(false)
    }
  }

  const resetCode = () => { otpSend.reset(); setStep('email'); setOtpCode('') }
  const resendBlocked = () => otpBlocked || otpSend.phase === 'sending' || otpSend.countdown > 0
  const handleResendOtp = () => {
    if (resendBlocked()) return
    clearErrors()
    sendOtp(email)
  }

  const emailFields = () => {
    const offersGoogle = !registering && googleLogin.available
    const googleRunning = google.busy && google.phase !== 'failed'
    const googleActionBlocked = loading || otpRequestPending || ['restoring', 'accepting'].includes(google.phase) || (google.busy && google.phase === 'failed')
    return <>
      {offersGoogle && <Button type="button" variant="secondary" size="xl" className="gugu-auth-google"
          disabled={googleActionBlocked}
          onClick={() => { setError(''); void (google.busy ? googleLogin.cancel() : googleLogin.start()) }}>
          <GoogleMark />{t(googleRunning ? 'auth.google.cancel' : 'auth.google.signIn')}
      </Button>}
      {googleRunning && <p role="status" className="gugu-auth-status">{t(google.phase === 'authorizing' ? 'auth.google.waiting' : 'auth.google.exchanging')}</p>}
      {google.failure && google.failure !== 'cancelled' && <LoginError message={t(`auth.google.${google.failure}`)} />}
      {google.notice && <LoginError message={t('auth.google.staleCallback')} />}
      {offersGoogle && <AuthDivider />}
      <AuthEmailField value={email} onChange={value => { setEmail(value); clearErrors() }} />
    </>
  }
  // AnimatePresence needs the keyed step forms as direct children so it can animate the outgoing form.
  const form = () => {
    const askingEmail = step === 'email'
    const formError = loginFormError({
      askingEmail, showExpiry: showPhoneLoginExpiry(mobile, authStatus, registering),
      error, sendError: otpSend.error, expiryMessage: t('auth.sessionExpired'),
    })
    const disabled = otpBlocked || (askingEmail ? !email : otpSend.phase !== 'sent' || otpCode.length !== 6)
    // Our validation uses the app language. Native bubbles can use the OS language and cover the submit button.
    return <motion.form key={step} {...stepMotion(reduceMotion, askingEmail ? -10 : 10)} onSubmit={askingEmail ? handleRequestOtp : handleVerifyOtp} noValidate={askingEmail} data-step={step} className="gugu-auth-form">
      {askingEmail ? emailFields() : <>
        <p role="status" aria-live="polite" className="gugu-auth-instructions">
          {t(otpSend.phase === 'sending' ? 'auth.otpSending' : otpSend.phase === 'sent' ? 'auth.otpSent' : 'auth.otpNotSent', { email: otpSend.email })}
        </p>
        <label htmlFor="gugu-auth-otp" className="gugu-auth-label">{t('auth.otpLabel')}</label>
        <input ref={otpInput} id="gugu-auth-otp" className="gugu-auth-input gugu-auth-otp" type="text" inputMode="numeric" maxLength={6}
          value={otpCode} autoComplete="one-time-code" placeholder={t('auth.otpPlaceholder')}
          onChange={(event) => { setOtpCode(event.target.value.replace(/\D/g, '').slice(0, 6)); clearErrors() }} />
      </>}
      {formError && <LoginError message={formError} />}
      <PrimaryButton disabled={disabled} loading={loading} label={t(submitFailed ? 'auth.retry' : askingEmail ? 'auth.continue' : 'auth.login')} />
      {!askingEmail && <div className="gugu-auth-actions">
        <Button type="button" variant="ghost" size="md" disabled={loading} onClick={() => { resetCode(); clearErrors() }}>{t('auth.changeEmail')}</Button>
        <Button type="button" variant="ghost" size="md" disabled={resendBlocked()} onClick={handleResendOtp}>
          {otpSend.countdown > 0 ? t('auth.resendCountdown', { seconds: otpSend.countdown }) : t('auth.resend')}
        </Button>
      </div>}
    </motion.form>
  }
  const loginCard = () => <div className="gugu-auth-login">
    <header className="gugu-auth-heading">
      <LoginBrandMark mobile={mobile} label={t('brand.name')} />
      <h1 id="gugu-auth-title">{t('auth.welcome')}</h1>
      <p>{t('auth.subtitle')}</p>
    </header>
    <AnimatePresence initial={false}>{form()}</AnimatePresence>
    {step === 'email' && (registering || needsConsent) && <div className="gugu-signup-consent-entry">
      <Button type="button" variant="ghost" size="sm" disabled={loading || otpRequestPending || (!registering && google.busy)} onClick={() => {
        otpSend.reset(); setRegistering(!registering); setConsent(undefined); setEmail(''); setOtpCode(''); setError('')
      }}>{t(registering ? 'auth.signup.back' : 'auth.signup.start')}</Button>
    </div>}
    {step === 'email' && <HelpImproveCheck />}
    {legal && <p className="gugu-auth-legal"><Trans i18nKey="auth.legal" ns="main" components={{
      terms: <a href={legal.terms} target="_blank" rel="noreferrer" />,
      privacy: <a href={legal.privacy} target="_blank" rel="noreferrer" />,
    }} /></p>}
    {invitation.invalid && <p role="alert" className="gugu-auth-error">{tTeam('invitationInvalid')}</p>}
    {invitation.pending && teamOffered === false && <p role="alert" className="gugu-auth-error">{tTeam('teamUnavailable')}</p>}
    {invitation.pending && teamOffered && loginInProgress && <p role="status" className="gugu-auth-status">{tTeam('finishCurrentLogin')}</p>}
    {teamOffered && <AuthAccountLink label={tTeam('loginEntry')} disabled={loginInProgress} onClick={() => setTeamMode(true)} />}
  </div>
  const loginPane = () => {
    const language = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'zh'
    return <div className={`gugu-auth-pane${showConsent ? ' gugu-signup-consent-pane' : ''}`}>{showTeam ? <TeamAuthPane key={invitation.version} googleEnabled={googleLogin.available}
        phoneSignInBrand={mobile ? <LoginBrandMark mobile label={t('brand.name')} /> : undefined} invitationLink={teamInvitation.readLink()} onPersonal={() => { teamInvitation.clear(); setTeamMode(false) }} />
        : showConsent ? <SignupConsentStep key={language} language={language} adapter={signupConsentAdapter}
        onAccepted={confirmed => { setConsent(confirmed); setEmail(''); resetCode() }}
        onBack={() => { setRegistering(false); setConsent(undefined); setEmail(''); setError(''); resetCode() }} /> : loginCard()}</div>
  }
  return <main className="gugu-auth-page" data-testid="login-page" data-mobile={mobile || undefined}>
    <section className="gugu-auth-shell" aria-labelledby={showConsent ? 'gugu-signup-consent-title' : 'gugu-auth-title'}>
      <aside className="gugu-auth-brand" aria-label={t('brand.name')}>
        <AuthBrandMotion />
        <div className="gugu-auth-brand-copy">
          <p className="gugu-auth-brand-line"><Trans i18nKey="auth.headline" ns="main" components={{ break: <br /> }} /></p>
          <p className="gugu-auth-brand-sub">{t('auth.brandSubtitle')}</p>
        </div>
      </aside>
      {loginPane()}
    </section>
    <div className="gugu-auth-window-drag" aria-hidden="true" />
  </main>
}
