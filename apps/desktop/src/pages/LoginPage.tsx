import { useEffect, useState, useSyncExternalStore, useRef, type ReactNode } from 'react'
import { readsKeyboardInset } from '@gugu/session-ui/react/primitives'
import { flushSync } from 'react-dom'
import { motion, AnimatePresence } from 'framer-motion'
import { Trans, useTranslation } from 'react-i18next'
import { authService } from '../lib/auth'
import { AccountKeptError } from '../lib/accountKeptError'
import { sessionCoordinator } from '../lib/sessionCoordinator'
import { googleLogin } from '../lib/googleLogin'
import type { GoogleLoginFailure } from '../lib/account/googleLoginFlow'
import { Button } from '@/components/ui/Button'
import { useBackLayer } from '@/components/ui/sheetStack'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion'
import { AuthBrandMotion } from './login/AuthBrandMotion'
import { GoogleMark } from './login/GoogleMark'
import { AuthDivider } from './login/AuthDivider'
import { AuthEmailField } from './login/AuthEmailField'
import { AuthPhoneField } from './login/AuthPhoneField'
import { requestPhoneOtp, verifyPhoneOtp } from '../lib/phoneAuth'
import { isMainlandMobile, spacedPhone } from '../lib/phoneNumber'
import { useCapability } from '../lib/installationCapabilities'
import { HelpImproveCheck } from '@/components/HelpImprove'
import { loginOtpRequestPending, subscribeLoginOtpRequests, type LoginOtpIntent } from '../lib/loginOtpTransport'
import { useLoginOtpSend } from './login/useLoginOtpSend'
import { LoginError } from './login/LoginError'
import { SignupConsentStep } from './login/SignupConsentStep'
import { signupConsentAdapter } from './login/signupConsentRuntime'
import { validSignupConsent, type SignupConsent } from '@/lib/signupConsent'
import './login/login.css'
import { inLanguage, inTheme } from '@/lib/brand'
import { brandViews, useBrand } from '@/lib/brand-react'
import { Fold, OwnServerEntry, OwnServerField, OwnServerLine } from './login/OwnServer'
import { useOwnServerParts } from './login/useOwnServerParts'
import { useOwnServerForm } from './login/ownServerStore'
import { edition } from '@gugu/edition/renderer'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useAuth } from '@/store/auth'
import { usePhoneViewport } from '@/mobile/usePhoneViewport'
import { sitePage } from '@gugu/core/shared/siteOrigin'

/** The terms and privacy pages live on the build's site; a build without one (a community backend) shows no legal line. */
const legalTerms = sitePage('zh/terms.html'), legalPrivacy = sitePage('zh/privacy.html')
const legal = legalTerms && legalPrivacy ? { terms: legalTerms, privacy: legalPrivacy } : null

function LoginBrandMark({ mobile, label }: { mobile: boolean; label: string }) {
  const { icon, phoneArt } = useBrand()
  if (mobile && phoneArt) return <img src={phoneArt} alt="" className="gugu-auth-phone-illustration" draggable={false} />
  return <img className={mobile ? 'gugu-auth-phone-logo' : 'gugu-auth-logo'} src={inTheme(icon)} alt={label} draggable={false} />
}

/** The brand's lines beside the app's animation, or beside the edition's picture of the organization. */
function LoginSide() {
  const { i18n } = useTranslation('main')
  const { slogan, subtitle } = useBrand(), { LoginSide: Side } = brandViews()
  const second = inLanguage(subtitle, i18n.language)
  const copy = <div className="gugu-auth-brand-copy">
    <p className="gugu-auth-brand-line">{inLanguage(slogan, i18n.language)}</p>
    {second && <p className="gugu-auth-brand-sub">{second}</p>}
  </div>
  const ours = <><AuthBrandMotion />{copy}</>
  return Side ? <Side copy={copy} fallback={ours} /> : ours
}

function stepMotion(reduceMotion: boolean, enterFrom: number) {
  return { initial: reduceMotion ? false as const : { opacity: 0, x: enterFrom }, animate: { opacity: 1, x: 0 },
    transition: reduceMotion ? { duration: 0 } : { duration: 0.15, ease: 'easeOut' as const } }
}
/** While an address is being typed, the form's button connects to it. */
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

function showLoginExpiry(status: string, registering: boolean) {
  return status === 'expired' && !registering
}

/** A suspended account is said the same way however it signed in. */
function googleFailureCopy(failure: Exclude<GoogleLoginFailure, 'cancelled'>) {
  return failure === 'suspended' ? 'auth.accountSuspended' as const : `auth.google.${failure}` as const
}

function selectField(input: HTMLInputElement | null) {
  input?.focus()
  input?.select()
}

/** Only on the page itself, not in the dialog over a signed-in window. */
function OnPage({ overWindow, children }: { overWindow?: boolean; children: ReactNode }) { return overWindow ? null : children }

/** `overWindow`: the dialog over a signed-in window, which signs in on the server in use and cannot change it. No
 *  Google there: its flow only runs signed out (googleLogin, authCallbacks), so the button would do nothing. */
export function LoginPage({ overWindow }: { overWindow?: boolean } = {}) {
  const mobile = useMobileShell()
  const { status: authStatus } = useAuth()
  // The login page is outside the product's shell: it reads the keyboard itself (@@@phone-keyboard-inset).
  usePhoneViewport(mobile)
  const { t, i18n } = useTranslation('main')
  const name = inLanguage(useBrand().name, i18n.language)
  const [step, setStep] = useState<'email' | 'otp'>('email')
  const [email, setEmail] = useState('')
  const [method, setMethod] = useState<'email' | 'phone'>('email')
  const [phone, setPhone] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [error, setError] = useState('')
  const [submitFailed, setSubmitFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [registering, setRegistering] = useState(false)
  const [consent, setConsent] = useState<SignupConsent>()
  const confirmedConsent = validSignupConsent(consent) && consent.document_version ===
    signupConsentAdapter.documentVersion(consent.document_version.endsWith('-en') ? 'en' : 'zh') ? consent : undefined
  const needsConsent = signupConsentAdapter.enabled
  const own = useOwnServerForm()
  // A phone account is made by its first code, so where signing up asks for consent there is no phone way yet.
  const phoneOffered = useCapability('phone_sign_in') && !needsConsent && !own.server
  const byPhone = phoneOffered && method === 'phone'
  const otpSend = useLoginOtpSend(byPhone ? requestPhoneOtp : undefined)
  const sendOtp = (address: string) => {
    const intent: LoginOtpIntent | undefined = !needsConsent ? undefined
      : registering && confirmedConsent ? { kind: 'signup', consent: confirmedConsent } : { kind: 'login' }
    return otpSend.send(address, intent)
  }
  const otpRequestPending = useSyncExternalStore(subscribeLoginOtpRequests, loginOtpRequestPending)
  const otpInput = useRef<HTMLInputElement>(null)
  // Each sent code, first or resent, puts the caret in the code field.
  useEffect(() => { if (step === 'otp' && otpSend.phase === 'sent') otpInput.current?.focus() }, [step, otpSend.phase])
  // A code that did not work is there to be retyped: the caret goes back to it with the digits selected.
  useEffect(() => { if (submitFailed && !loading) selectField(otpInput.current) }, [submitFailed, loading])
  const verifying = useRef(false)
  const reduceMotion = usePrefersReducedMotion()
  const google = useSyncExternalStore(googleLogin.subscribe, googleLogin.getSnapshot)
  const otpBlocked = google.busy || loading
  const loginInProgress = otpBlocked || otpRequestPending
  const googleAvailable = !overWindow && googleLogin.available
  const other = edition.login.useSignIn({ busy: loginInProgress, googleAvailable, personal: overWindow,
    brand: mobile ? <LoginBrandMark mobile label={name} /> : undefined,
    ownServer: useOwnServerParts(otpBlocked, overWindow) })
  const showConsent = !other.pane && needsConsent && registering && !confirmedConsent

  const clearErrors = () => { setError(''); setSubmitFailed(false) }
  const handleRequestOtp = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (otpBlocked) return
    const address = byPhone ? phone : email.trim()
    if (byPhone) {
      if (!isMainlandMobile(address)) { setError(t('auth.phone.invalid')); return }
    } else {
      if (!address) { setError(t('auth.emailRequired')); return }
      // Keep the validation error in the app language and out of the browser's popup.
      if (!e.currentTarget.checkValidity()) { setError(t(address.includes('@') ? 'auth.invalidEmail' : 'auth.emailMissingAt')); return }
      setEmail(address)
    }
    setStep('otp')
    clearErrors()
    void sendOtp(address).then(showRefusal)
  }
  // A server that takes no new account sent no code: there is nothing to type, so stay on the address.
  const showRefusal = (settled: { refused?: boolean; error?: string } | undefined) => {
    if (!settled?.refused) return
    otpSend.reset()
    setStep('email')
    setError(settled.error!)
  }

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault()
    if (google.busy || otpSend.phase !== 'sent' || otpCode.length !== 6 || verifying.current) return
    verifying.current = true
    setLoading(true)
    setSubmitFailed(false)
    try {
      const attempt = sessionCoordinator.beginInteractiveLogin()
      const result = byPhone ? await verifyPhoneOtp(phone, otpCode) : await authService.verifyLoginOtp(email, otpCode)
      let failure: string | undefined
      if (!result.success) {
        // While resend is disabled, ask the user to check the digits.
        failure = result.otpRejected && otpSend.countdown > 0 ? t(byPhone ? 'auth.phone.checkDigits' : 'auth.otpCheckDigits')
          : result.error ?? t('auth.verifyFailed')
      } else if (result.session) {
        await sessionCoordinator.acceptInteractiveSession(attempt, result.session).catch((error: unknown) => {
          // The coordinator already logs why the local save failed.
          failure = error instanceof AccountKeptError ? error.message : t('auth.sessionStorageFailed')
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
  // The address is there to be corrected. It takes the caret inside this click, so the phone keyboard stays up.
  const focusAddress = (change: () => void) => {
    flushSync(change)
    document.getElementById(byPhone ? 'gugu-auth-email' : 'gugu-auth-phone')?.focus()
  }
  const changeAddress = () => {
    flushSync(() => { resetCode(); clearErrors() })
    document.getElementById(byPhone ? 'gugu-auth-phone' : 'gugu-auth-email')?.focus()
  }
  const switchMethod = () => focusAddress(() => { resetCode(); clearErrors(); setMethod(byPhone ? 'email' : 'phone') })
  const toggleRegistering = () => { otpSend.reset(); setRegistering(!registering); setConsent(undefined); setEmail(''); setOtpCode(''); setError('') }
  // Android Back = the 返回登录 button under the card, only while it is drawn (the consent page registers its own).
  useBackLayer(toggleRegistering, mobile && registering && step === 'email' && !other.pane && !showConsent)
  const resendBlocked = () => otpBlocked || otpSend.phase === 'sending' || otpSend.countdown > 0
  const handleResendOtp = () => {
    if (resendBlocked()) return
    clearErrors()
    sendOtp(byPhone ? phone : email)
  }

  const addressFields = () => {
    const offersGoogle = !registering && googleAvailable
    const googleRunning = google.busy && google.phase !== 'failed'
    // Past the browser there is nothing left to cancel.
    const googleFinishing = ['restoring', 'accepting'].includes(google.phase)
    const googleActionBlocked = loading || otpRequestPending || googleFinishing || (google.busy && google.phase === 'failed')
    return <>
      <Fold open={!own.addressing && !own.server}>
      {offersGoogle && <Button type="button" variant="secondary" size="xl" className="gugu-auth-google"
          disabled={googleActionBlocked}
          onClick={() => { setError(''); void (google.busy ? googleLogin.cancel() : googleLogin.start()) }}>
          <GoogleMark />{t(googleRunning && !googleFinishing ? 'auth.google.cancel' : 'auth.google.signIn')}
      </Button>}
      {phoneOffered && <Button type="button" variant="secondary" size="xl" className="gugu-auth-method"
          disabled={loginInProgress} onClick={switchMethod}>{t(byPhone ? 'auth.phone.useEmail' : 'auth.phone.usePhone')}</Button>}
      {googleRunning && <p role="status" className="gugu-auth-status">{t(google.phase === 'authorizing' ? 'auth.google.waiting' : 'auth.google.exchanging')}</p>}
      {google.failure && google.failure !== 'cancelled' && <LoginError message={t(googleFailureCopy(google.failure))} />}
      {google.notice && <LoginError message={t('auth.google.staleCallback')} />}
      {(offersGoogle || phoneOffered) && <AuthDivider />}
      </Fold>
      <Fold open={!own.addressing} className={own.addressing || own.server ? 'gg-own-gap' : ''}>
        {byPhone ? <>
          <AuthPhoneField value={phone} onChange={value => { setPhone(value); clearErrors() }} />
          <p className="gugu-auth-hint">{t('auth.phone.linkHint')}</p>
        </> : <AuthEmailField value={email} onChange={value => { setEmail(value); clearErrors() }} />}
      </Fold>
    </>
  }
  const resendLabel = otpSend.countdown > 0 ? t('auth.resendCountdown', { seconds: otpSend.countdown }) : t('auth.resend')
  /** No code went out: sending one is the only thing left to do, so the form's button does it. */
  const unsent = step === 'otp' && otpSend.phase === 'failed'
  const primaryButton = (askingEmail: boolean, disabled: boolean) => <PrimaryButton
    disabled={own.addressing ? !own.ready : disabled} loading={own.addressing ? own.joining : loading}
    label={own.addressing ? t('ownServer.connect') : unsent ? resendLabel : t(submitFailed ? 'auth.retry' : askingEmail ? 'auth.continue' : 'auth.login')} />
  // AnimatePresence needs the keyed step forms as direct children so it can animate the outgoing form.
  const form = () => {
    const askingEmail = step === 'email'
    const address = byPhone ? phone : email
    const formError = loginFormError({
      askingEmail, showExpiry: showLoginExpiry(authStatus, registering),
      error, sendError: otpSend.error, expiryMessage: t('auth.sessionExpired'),
    })
    const disabled = unsent ? resendBlocked() : otpBlocked || (askingEmail ? !address : otpSend.phase !== 'sent' || otpCode.length !== 6)
    // Our validation uses the app language. Native bubbles can use the OS language and cover the submit button.
    return <motion.form key={step} {...stepMotion(reduceMotion, askingEmail ? -10 : 10)} onSubmit={own.addressing ? event => { event.preventDefault(); own.submit() } : askingEmail ? handleRequestOtp : unsent ? event => { event.preventDefault(); handleResendOtp() } : handleVerifyOtp} noValidate={askingEmail} data-step={step} data-own={own.server ? '' : undefined} className="gugu-auth-form">
      {askingEmail ? addressFields() : <>
        <p role="status" aria-live="polite" className="gugu-auth-instructions">
          {t(otpSend.phase === 'sending' ? 'auth.otpSending' : otpSend.phase === 'sent' ? 'auth.otpSent' : 'auth.otpNotSent', { email: byPhone ? spacedPhone(otpSend.email) : otpSend.email })}
        </p>
        <label htmlFor="gugu-auth-otp" className="gugu-auth-label">{t('auth.otpLabel')}</label>
        <input ref={otpInput} id="gugu-auth-otp" className="gugu-auth-input gugu-auth-otp" type="text" inputMode="numeric" maxLength={6}
          value={otpCode} autoComplete="one-time-code" placeholder={t('auth.otpPlaceholder')}
          onChange={(event) => { setOtpCode(event.target.value.replace(/\D/g, '').slice(0, 6)); clearErrors() }} />
      </>}
      {formError && !own.addressing && <LoginError message={formError} />}
      {primaryButton(askingEmail, disabled)}
      {!askingEmail && <div className="gugu-auth-actions">
        <Button type="button" variant="ghost" size="md" disabled={loading} onClick={changeAddress}>{t(byPhone ? 'auth.phone.change' : 'auth.changeEmail')}</Button>
        {!unsent && <Button type="button" variant="ghost" size="md" disabled={resendBlocked()} onClick={handleResendOtp}>{resendLabel}</Button>}
      </div>}
    </motion.form>
  }
  // What only the official sign-in says, under the form.
  const officialNotes = () => <>
    {step === 'email' && <HelpImproveCheck />}
    {legal && <p className="gugu-auth-legal"><Trans i18nKey="auth.legal" ns="main" components={{
      terms: <a href={legal.terms} target="_blank" rel="noreferrer" />,
      privacy: <a href={legal.privacy} target="_blank" rel="noreferrer" />,
    }} /></p>}
  </>
  const loginCard = () => <div className="gugu-auth-login">
    <header className="gugu-auth-heading">
      <LoginBrandMark mobile={mobile} label={name} />
      <h1 id="gugu-auth-title">{t('auth.welcome')}</h1>
      <OwnServerLine text={t('auth.subtitle')} />
    </header>
    <OnPage overWindow={overWindow}><OwnServerField locked={step !== 'email' || otpBlocked} /></OnPage>
    <AnimatePresence initial={false}>{form()}</AnimatePresence>
    {step === 'email' && !own.addressing && (registering || needsConsent) && <div className="gugu-signup-consent-entry">
      <Button type="button" variant="ghost" size="sm" disabled={loading || otpRequestPending || (!registering && google.busy)} onClick={toggleRegistering}>{t(registering ? 'auth.signup.back' : 'auth.signup.start')}</Button>
    </div>}
    {!own.addressing && !own.server && officialNotes()}
    {!overWindow && step === 'email' && !registering && <OwnServerEntry disabled={otpBlocked || own.joining} />}
    {!own.addressing && other.footer}
  </div>
  const loginPane = () => {
    const language = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'zh'
    return <div className={`gugu-auth-pane${showConsent ? ' gugu-signup-consent-pane' : ''}`}>{other.pane ?? (showConsent ? <SignupConsentStep key={language} language={language} adapter={signupConsentAdapter}
        onAccepted={confirmed => { setConsent(confirmed); setEmail(''); resetCode() }}
        onBack={() => { setRegistering(false); setConsent(undefined); setEmail(''); setError(''); resetCode() }} /> : loginCard())}</div>
  }
  return <main ref={readsKeyboardInset} className="gugu-auth-page" data-testid="login-page" data-mobile={mobile || undefined}>
    <section className="gugu-auth-shell" aria-labelledby={showConsent ? 'gugu-signup-consent-title' : 'gugu-auth-title'}>
      <aside className="gugu-auth-brand" aria-label={name}><LoginSide /></aside>
      {loginPane()}
    </section>
    <div className="gugu-auth-window-drag" aria-hidden="true" />
    <OnPage overWindow={overWindow}>{other.overlay}</OnPage>
  </main>
}
