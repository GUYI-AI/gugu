import { useState, useLayoutEffect, useSyncExternalStore, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { publicAssetPath } from '@gugu/core/shared/ui/publicAssets'
import { Trans, useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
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
import { AuthAccountLink } from './login/AuthAccountLink'
import { retainStartupMotion } from '../lib/startup-motion'
import { loginOtpRequestPending, subscribeLoginOtpRequests } from '../lib/loginOtpTransport'
import { useLoginOtpSend } from './login/useLoginOtpSend'
import { LoginError } from './login/LoginError'
import { SignupConsentStep } from './login/SignupConsentStep'
import { signupConsentAdapter } from './login/signupConsentRuntime'
import { validSignupConsent, type SignupConsent } from '@/lib/signupConsent'
import type { LoginOtpIntent } from '@/lib/loginOtpTransport'
import './login/login.css'
import { TeamAuthPane } from '@/features/team/TeamAuthPane'
import { teamInvitation } from '@/features/team/invitation'
import { useMobileShell } from '@/hooks/useMobileShell'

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

type GoogleSnapshot = ReturnType<typeof googleLogin.getSnapshot>
type TeamInvitationSnapshot = ReturnType<typeof teamInvitation.getSnapshot>

function signupOtpState(registering: boolean, consent: SignupConsent | undefined) {
  const consentLanguage = consent?.document_version.endsWith('-en') ? 'en' : 'zh'
  const confirmedConsent = validSignupConsent(consent)
    && consent.document_version === signupConsentAdapter.documentVersion(consentLanguage) ? consent : undefined
  const otpIntent: LoginOtpIntent | undefined = !signupConsentAdapter.enabled ? undefined
    : registering && confirmedConsent ? { kind: 'signup', consent: confirmedConsent } : { kind: 'login' }
  return { confirmedConsent, otpIntent }
}

function otpVerificationError(result: { otpRejected?: boolean; error?: string }, countdown: number, t: TFunction<'main'>) {
  // Within the resend wait the code cannot have expired yet, and the resend button is still greyed out:
  // asking for a new code there points at a control that does not work.
  return result.otpRejected && countdown > 0 ? t('auth.otpCheckDigits') : result.error ?? t('auth.verifyFailed')
}

function usePersonalLogin(t: TFunction<'main'>) {
  const [step, setStep] = useState<Step>('email')
  const [email, setEmail] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [error, setError] = useState('')
  const [submitFailed, setSubmitFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [registering, setRegistering] = useState(false)
  const [consent, setConsent] = useState<SignupConsent>()
  const { confirmedConsent, otpIntent } = signupOtpState(registering, consent)
  const otpSend = useLoginOtpSend()
  const otpRequestPending = useSyncExternalStore(subscribeLoginOtpRequests, loginOtpRequestPending)
  const verifying = useRef(false)

  const handleRequestOtp = (e: React.FormEvent, blocked: boolean) => {
    e.preventDefault()
    if (blocked) return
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

  const handleVerifyOtp = async (e: React.FormEvent, googleBusy: boolean) => {
    e.preventDefault()
    if (googleBusy || otpSend.phase !== 'sent' || otpCode.length !== 6 || verifying.current) return
    verifying.current = true
    setLoading(true)
    setSubmitFailed(false)
    const attempt = sessionCoordinator.beginInteractiveLogin()
    const result = await authService.verifyLoginOtp(email, otpCode)
    if (result.success && result.session) await sessionCoordinator.acceptInteractiveSession(attempt, result.session)
    verifying.current = false
    setLoading(false)
    if (!result.success) {
      setError(otpVerificationError(result, otpSend.countdown, t))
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

  const handleResendOtp = (blocked: boolean) => {
    if (blocked || otpSend.phase === 'sending' || otpSend.countdown > 0) return
    setError('')
    setSubmitFailed(false)
    void otpSend.send(email, otpIntent)
  }

  function changeEmailInput(value: string) {
    setEmail(value)
    setError('')
    setSubmitFailed(false)
  }

  function changeOtpInput(value: string) {
    setOtpCode(value.replace(/\D/g, '').slice(0, 6))
    setError('')
    setSubmitFailed(false)
  }

  function acceptConsent(confirmed: SignupConsent) {
    setConsent(confirmed)
    setStep('email')
    setEmail('')
    setOtpCode('')
    otpSend.reset()
  }

  function backFromConsent() {
    setRegistering(false)
    setConsent(undefined)
    setStep('email')
    setEmail('')
    setOtpCode('')
    setError('')
    otpSend.reset()
  }

  function startSignup() {
    otpSend.reset()
    setEmail('')
    setOtpCode('')
    setError('')
    setConsent(undefined)
    setRegistering(true)
  }

  function leaveSignup() {
    otpSend.reset()
    setRegistering(false)
    setConsent(undefined)
    setEmail('')
    setOtpCode('')
    setError('')
  }

  return {
    step, email, otpCode, error, submitFailed, loading, registering, confirmedConsent, otpSend, otpRequestPending,
    handleRequestOtp, handleVerifyOtp, handleChangeEmail, handleResendOtp, changeEmailInput, changeOtpInput,
    acceptConsent, backFromConsent, startSignup, leaveSignup, clearError: () => setError(''),
  }
}

type PersonalLogin = ReturnType<typeof usePersonalLogin>

function googleActionDisabled(google: GoogleSnapshot, loading: boolean, otpRequestPending: boolean) {
  return loading || otpRequestPending || google.phase === 'restoring' || google.phase === 'accepting' || (google.busy && google.phase === 'failed')
}

function GoogleLoginActions({ google, googleEnabled, loading, otpRequestPending, registering, t, clearError }: {
  google: GoogleSnapshot
  googleEnabled: boolean
  loading: boolean
  otpRequestPending: boolean
  registering: boolean
  t: TFunction<'main'>
  clearError: () => void
}) {
  const inProgress = google.busy && google.phase !== 'failed'
  return <>
    {!registering && googleLogin.available && (googleEnabled || inProgress) && <Button type="button" variant="secondary" size="xl" className="gugu-auth-google"
        disabled={googleActionDisabled(google, loading, otpRequestPending)}
        onClick={() => { clearError(); void (google.busy ? googleLogin.cancel() : googleLogin.start()) }}>
        <GoogleMark />{t(inProgress ? 'auth.google.cancel' : 'auth.google.signIn')}
    </Button>}
    {inProgress && <p role="status" className="gugu-auth-status">{t(google.phase === 'authorizing' ? 'auth.google.waiting' : 'auth.google.exchanging')}</p>}
    {/* 用户自己退出(取消键、Google 页上取消、关掉授权浏览器)只是回到原样,❌ 报错。 */}
    {google.failure && google.failure !== 'cancelled' && <LoginError message={t(`auth.google.${google.failure}`)} />}
    {google.notice && <LoginError message={t('auth.google.staleCallback')} />}
    {!registering && googleLogin.available && googleEnabled && <div className="gugu-auth-divider">{t('auth.or')}</div>}
  </>
}

function renderEmailForm(login: PersonalLogin, google: GoogleSnapshot, googleEnabled: boolean, reduceMotion: boolean, blocked: boolean, t: TFunction<'main'>) {
  const { email, loading, error, submitFailed, registering, otpRequestPending, changeEmailInput, handleRequestOtp, clearError } = login
  return <motion.form key="email" {...stepMotion(reduceMotion, -10)} onSubmit={event => handleRequestOtp(event, blocked)} noValidate className="gugu-auth-form">
    <GoogleLoginActions google={google} googleEnabled={googleEnabled} loading={loading} otpRequestPending={otpRequestPending}
      registering={registering} t={t} clearError={clearError} />
    <label htmlFor="gugu-auth-email" className="gugu-auth-label">{t('auth.emailLabel')}</label>
    <input id="gugu-auth-email" className="gugu-auth-input" type="email" inputMode="email" autoComplete="email"
      value={email} placeholder={t('auth.emailPlaceholder')}
      onChange={(event) => changeEmailInput(event.target.value)} />
    {error && <LoginError message={error} />}
    <PrimaryButton disabled={loading || google.busy || !email} loading={loading} label={t(submitFailed ? 'auth.retry' : 'auth.continue')} />
  </motion.form>
}

function renderOtpForm(login: PersonalLogin, googleBusy: boolean, reduceMotion: boolean, blocked: boolean, t: TFunction<'main'>) {
  const { otpCode, otpSend, loading, error, submitFailed, changeOtpInput, handleVerifyOtp, handleChangeEmail, handleResendOtp } = login
  return <motion.form key="otp" {...stepMotion(reduceMotion, 10)} onSubmit={event => handleVerifyOtp(event, googleBusy)} className="gugu-auth-form">
    <p role="status" aria-live="polite" className="gugu-auth-instructions">
      {t(otpSend.phase === 'sending' ? 'auth.otpSending' : otpSend.phase === 'sent' ? 'auth.otpSent' : 'auth.otpNotSent', { email: otpSend.email })}
    </p>
    <label htmlFor="gugu-auth-otp" className="gugu-auth-label">{t('auth.otpLabel')}</label>
    <input id="gugu-auth-otp" className="gugu-auth-input gugu-auth-otp" type="text" inputMode="numeric" maxLength={6}
      value={otpCode} autoComplete="one-time-code" placeholder={t('auth.otpPlaceholder')}
      onChange={(event) => changeOtpInput(event.target.value)} />
    {(otpSend.error || error) && <LoginError message={otpSend.error || error} />}
    <PrimaryButton disabled={otpSend.phase !== 'sent' || otpCode.length !== 6 || loading || googleBusy} loading={loading} label={t(submitFailed ? 'auth.retry' : 'auth.login')} />
    <div className="gugu-auth-actions">
      <Button type="button" variant="ghost" size="md" disabled={loading} onClick={handleChangeEmail}>{t('auth.changeEmail')}</Button>
      <Button type="button" variant="ghost" size="md" disabled={loading || googleBusy || otpSend.phase === 'sending' || otpSend.countdown > 0} onClick={() => handleResendOtp(blocked)}>
        {otpSend.countdown > 0 ? t('auth.resendCountdown', { seconds: otpSend.countdown }) : t('auth.resend')}
      </Button>
    </div>
  </motion.form>
}

function SignupEntry({ login, googleBusy, t }: { login: PersonalLogin; googleBusy: boolean; t: TFunction<'main'> }) {
  if (login.step !== 'email') return null
  if (login.registering) return <div className="gugu-signup-consent-entry">
    <Button type="button" variant="ghost" size="sm" disabled={login.loading || login.otpRequestPending} onClick={login.leaveSignup}>{t('auth.signup.back')}</Button>
  </div>
  if (!signupConsentAdapter.enabled) return null
  return <div className="gugu-signup-consent-entry">
    <Button type="button" variant="ghost" size="sm" disabled={login.loading || googleBusy || login.otpRequestPending} onClick={login.startSignup}>{t('auth.signup.start')}</Button>
  </div>
}

function LoginCard({ login, google, googleEnabled, reduceMotion, invitation, onTeam, t, tTeam }: {
  login: PersonalLogin
  google: GoogleSnapshot
  googleEnabled: boolean
  reduceMotion: boolean
  invitation: TeamInvitationSnapshot
  onTeam: () => void
  t: TFunction<'main'>
  tTeam: TFunction<'team'>
}) {
  const otpBlocked = login.loading || google.busy
  const teamBlocked = otpBlocked || login.otpRequestPending
  return <div className="gugu-auth-login">
    <header className="gugu-auth-heading">
      <img className="gugu-auth-logo" src={APP_LOGO_URL} alt={t('brand.name')} draggable={false} />
      <h1 id="gugu-auth-title">{t('auth.welcome')}</h1>
      <p>{t('auth.subtitle')}</p>
    </header>
    {/* Keep the keyed motion forms as direct children of AnimatePresence. */}
    <AnimatePresence initial={false}>
      {login.step === 'email' && renderEmailForm(login, google, googleEnabled, reduceMotion, otpBlocked, t)}
      {login.step === 'otp' && renderOtpForm(login, google.busy, reduceMotion, otpBlocked, t)}
    </AnimatePresence>
    <SignupEntry login={login} googleBusy={google.busy} t={t} />
    <p className="gugu-auth-legal"><Trans i18nKey="auth.legal" ns="main" components={{
      terms: <a href="https://gugu.nextmind.space/zh/terms.html" target="_blank" rel="noreferrer" />,
      privacy: <a href="https://gugu.nextmind.space/zh/privacy.html" target="_blank" rel="noreferrer" />,
    }} /></p>
    {invitation.invalid && <p role="alert" className="gugu-auth-error">{tTeam('invitationInvalid')}</p>}
    {invitation.pending && teamBlocked && <p role="status" className="gugu-auth-status">{tTeam('finishCurrentLogin')}</p>}
    <AuthAccountLink label={tTeam('loginEntry')} disabled={teamBlocked} onClick={onTeam} />
  </div>
}

function loginVisibility(teamMode: boolean, invitation: TeamInvitationSnapshot, google: GoogleSnapshot, login: PersonalLogin) {
  const showTeam = teamMode || (invitation.pending && !google.busy && !login.loading && !login.otpRequestPending)
  const showConsent = !showTeam && signupConsentAdapter.enabled && login.registering && !login.confirmedConsent
  return { showTeam, showConsent }
}

export function LoginPage() {
  const mobile = useMobileShell()
  const { t, i18n } = useTranslation('main')
  const { t: tTeam } = useTranslation('team')
  const invitation = useSyncExternalStore(teamInvitation.subscribe, teamInvitation.getSnapshot)
  const [teamMode, setTeamMode] = useState(false)
  const providers = useReplica(googleProviderEnabled, googleLogin.available ? [] : null)
  // null = not known yet (the sign-in methods draw a placeholder). An unreadable answer hides the Google button.
  const googleEnabled = !googleLogin.available ? false : providers.state === 'unknown' ? null : providers.state === 'value' && providers.value
  const login = usePersonalLogin(t)
  const language = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'zh'
  const reduceMotion = usePrefersReducedMotion()
  const google = useSyncExternalStore(googleLogin.subscribe, googleLogin.getSnapshot)
  const { showTeam, showConsent } = loginVisibility(teamMode, invitation, google, login)
  const waitingForMethods = !showTeam && googleEnabled === null
  useLayoutEffect(() => googleEnabled === null ? retainStartupMotion() : undefined, [googleEnabled])

  return <main className="gugu-auth-page" data-mobile={mobile || undefined}>
    <section className="gugu-auth-shell" aria-labelledby={waitingForMethods ? undefined : showConsent ? 'gugu-signup-consent-title' : 'gugu-auth-title'} aria-busy={waitingForMethods}>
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
        onAccepted={login.acceptConsent} onBack={login.backFromConsent} /> : <LoginCard login={login} google={google} googleEnabled={googleEnabled}
          reduceMotion={reduceMotion} invitation={invitation} onTeam={() => setTeamMode(true)} t={t} tTeam={tTeam} />}</div>
    </section>
    <div className="gugu-auth-window-drag" aria-hidden="true" />
  </main>
}
