import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { User } from '@supabase/supabase-js'
import { replica, useReplica } from '../../lib/replica'
import { Unknown } from '../ui/Unknown'
import { useTranslation } from 'react-i18next'
import { AccountLinking, AccountLinkingError, loginMethodNotice, loginMethods, type CodeProof, type LoginMethodNotice } from '../../lib/accountLinking'
import { accountGoogleAvailable, cancelAccountGoogle, createAccountLinking } from '../../lib/accountLinkingAdapter'
import { userVisibleAuthError } from '../../lib/authErrors'
import { Button } from '../ui/Button'
import { SettingsGroup, SettingsNote, SettingsRow } from './SettingsPrimitives'
import { SettingsSelect } from './SettingsSelect'
import { RefreshFailed } from '../ui/RefreshFailed'
import { ReadFailed } from '@/components/ui/ReadFailed'
import { messageForUser } from '@/lib/userFacingError'
import { useCapability } from '@/lib/installationCapabilities'
import { backend } from '@gugu/core/cloud/backend'
import { SmsRefused } from '@/lib/phoneAuth'
import { isPhoneAccount } from '@gugu/core/shared/accountEmail'
import { displayPhone, isMainlandMobile, phoneDigits, spacedPhone } from '@/lib/phoneNumber'

type Action = 'email' | 'link' | 'unlink' | 'phone'
type Proof = CodeProof | 'google'

type LoginMethodsView = { phone: string; email: string; emailIdentity: boolean; google: boolean; googleEmail: string; provider: string | null; notice: LoginMethodNotice | null }

function viewOf(user: User): LoginMethodsView {
  const methods = loginMethods(user)
  return { phone: methods.phone, email: methods.email, emailIdentity: !!methods.emailIdentity, google: !!methods.google, googleEmail: methods.googleEmail,
    provider: typeof user.app_metadata.provider === 'string' ? user.app_metadata.provider : null, notice: loginMethodNotice(user) }
}

const loginMethodsModel = replica({
  name: 'loginMethods',
  scope: 'account',
  read: async (userId) => {
    const controller = createAccountLinking(userId)
    try { return viewOf(await controller.read()) } finally { controller.dispose() }
  },
  persist: { maxBytes: 1024, maxEntries: 1 },
})
type Stage = 'idle' | 'verify' | 'email' | 'email-code' | 'phone' | 'phone-code' | 'unlink' | 'signout'

function maskPhoneLoginAddress(address: string) {
  const at = address.lastIndexOf('@')
  return at > 0 ? `${Array.from(address)[0]} · · · ${address.slice(at)}` : address
}
function LoginMethodValue({ label, value, mobile, action }: { label: string; value: string; mobile: boolean; action?: ReactNode }) {
  if (!mobile) return <SettingsRow title={label} description={value} control={action} />
  return <>
    <SettingsRow title={label} control={<span className="gg-settings-row-value">{maskPhoneLoginAddress(value)}</span>} />
    {action}
  </>
}

export function AccountLoginMethods({ userId, mobile = false, onEmailChanged }: { userId: string; mobile?: boolean; onEmailChanged(email: string): void }) {
  const { t } = useTranslation('settings')
  const service = useRef<AccountLinking | null>(null)
  const reading = useReplica(loginMethodsModel, [])
  const methods = reading.state === 'value' ? reading.value : null
  const [stage, setStage] = useState<Stage>('idle')
  const [action, setAction] = useState<Action>('email')
  const [methodChoice, setMethod] = useState<Proof | null>(null)
  const [code, setCode] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const phoneOffered = useCapability('phone_sign_in')
  // As on the sign-in screen: a server the person typed has no Google, so only an identity already linked is shown.
  const googleOffered = backend().google === true
  const [confirmation, setConfirmation] = useState<'new' | 'current'>('new')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [googlePending, setGooglePending] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  useEffect(() => {
    const controller = service.current = createAccountLinking(userId)
    setStage(controller.hasPendingUnlink() ? 'signout' : 'idle')
    return () => { controller.dispose(); service.current = null; void cancelAccountGoogle() }
  }, [userId])

  async function run(work: (controller: AccountLinking) => Promise<void>) {
    const controller = service.current
    if (!controller || busy) return
    setBusy(true); setError(''); setMessage('')
    try { await work(controller) } catch (reason) {
      setError(errorText(reason))
      if (reason instanceof AccountLinkingError && reason.code === 'verifyRequired') { setStage('verify'); setSent(false); setCode('') }
      // A successful server mutation followed by a failed notice/sign-out must remain visible.
      try { await loginMethodsModel.reread() } catch { /* Preserve the operation's actionable error. */ }
    } finally { setBusy(false) }
  }
  async function refreshed(noticeSaved: boolean) {
    const latest = await loginMethodsModel.reread()
    onEmailChanged(latest.email)
    setStage('idle'); setCode('')
    setMessage(t(noticeSaved ? 'loginMethods.saved' : 'loginMethods.noticeFailed'))
  }
  function begin(next: Action) { setAction(next); setStage('verify'); setSent(false); setCode(''); setError(''); setMessage('') }
  async function verified(controller: AccountLinking) {
    setCode('')
    if (action === 'link') {
      setGooglePending(true)
      try { await refreshed(await controller.linkGoogle()) } finally { setGooglePending(false) }
    } else setStage(action)
  }
  const errorText = (reason: unknown) => reason instanceof AccountLinkingError ? t(`loginMethods.errors.${reason.code}`)
    : reason instanceof SmsRefused ? reason.message : userVisibleAuthError(reason)
  const alert = error
  const button = (label: string, onClick: () => void, disabled = false) => <Button type="button" variant="ghost" size="sm" disabled={busy || disabled} onClick={onClick}>{label}</Button>
  // A method's own action: a phone gives it a line of its own, pressable across its whole width.
  const methodAction = (label: string, onClick: () => void, disabled = false) => <Button type="button" variant="ghost" size="sm"
    className={mobile ? 'gg-phone-settings-action' : undefined} disabled={busy || disabled} onClick={onClick}>{label}</Button>

  const verificationRow = (methods: LoginMethodsView) => {
    const offered: Proof[] = [methods.emailIdentity && 'email', methods.google && 'google', methods.phone && 'sms'].filter(Boolean) as Proof[]
    // By default, the way the account was made.
    const preferred = methodChoice ?? (methods.provider === 'google' ? 'google' : methods.provider === 'phone' ? 'sms' : 'email')
    const verificationMethod = offered.includes(preferred) ? preferred : offered[0] ?? 'email'
    // Google proves itself by signing in again; the others by a code.
    const codeProof = verificationMethod === 'google' ? null : verificationMethod
    const request = async (controller: AccountLinking, by: CodeProof) => {
      await controller.requestVerification(by)
      setSent(true)
    }
    const verify = async (controller: AccountLinking, by: CodeProof) => {
      await controller.verifyCode(by, code)
      await verified(controller)
    }
    return <SettingsRow layout="field" title={t('loginMethods.verifyTitle')} description={t('loginMethods.verifyNote')} control={<div className="flex w-full flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          {methods.emailIdentity && button(t('loginMethods.byEmail'), () => { setMethod('email'); setSent(false); setCode('') }, verificationMethod === 'email')}
          {methods.google && accountGoogleAvailable() && button(t('loginMethods.byGoogle'), () => { setMethod('google'); setCode('') }, verificationMethod === 'google')}
          {methods.phone && button(t('loginMethods.bySms'), () => { setMethod('sms'); setSent(false); setCode('') }, verificationMethod === 'sms')}
        </div>
        {codeProof ? <>
          {button(t(sent ? 'loginMethods.resend' : 'loginMethods.sendCode'), () => { void run(controller => request(controller, codeProof)) })}
          {sent && <>
            <label htmlFor="account-verify-code">{t('loginMethods.code')}</label>
            <input id="account-verify-code" className="gg-settings-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
            {button(t('loginMethods.verify'), () => { void run(controller => verify(controller, codeProof)) }, code.length !== 6)}
          </>}
        </> : button(t('loginMethods.byGoogle'), () => { void run(async controller => {
          setGooglePending(true)
          try { await controller.verifyGoogle(); await verified(controller) } finally { setGooglePending(false) }
        }) })}
      </div>} />
  }
  const emailMethod = (current: LoginMethodsView) => {
    const label = t('loginMethods.email')
    const actionLabel = t('loginMethods.changeEmail')
    return <LoginMethodValue label={label} value={current.email} mobile={mobile} action={methodAction(actionLabel, () => begin('email'), stage !== 'idle')} />
  }
  // A change in progress: the check that it is the account's owner, then the number and its code.
  const phoneStages = (current: LoginMethodsView) => <>
    {stage === 'phone' && <SettingsRow layout="field" title={<label htmlFor="account-new-phone">{t('loginMethods.newPhone')}</label>} control={<div className="flex w-full flex-col gap-2">
      <div className="gg-account-phone">
        <span aria-hidden="true">+86</span>
        <input id="account-new-phone" type="tel" inputMode="numeric" autoComplete="tel-national" className="gg-settings-input" value={spacedPhone(phone)} onChange={event => setPhone(phoneDigits(event.target.value))} />
      </div>
      {button(t('loginMethods.sendCode'), () => { void run(async controller => { await controller.changePhone(phone); setStage('phone-code'); setCode('') }) },
        !isMainlandMobile(phone) || `86${phone}` === current.phone)}
    </div>} />}
    {stage === 'phone-code' && <SettingsRow layout="field" title={<label htmlFor="account-phone-code">{t('loginMethods.code')}</label>} description={t('loginMethods.phoneCodeNote', { phone: spacedPhone(phone) })} control={<div className="flex w-full flex-col gap-2">
      <input id="account-phone-code" className="gg-settings-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
      {button(t('loginMethods.confirmPhone'), () => { void run(async controller => { await controller.confirmPhone(phone, code); setPhone(''); await refreshed(true) }) }, code.length !== 6)}
    </div>} />}
  </>
  const phoneMethod = (current: LoginMethodsView) => <LoginMethodValue label={t('loginMethods.phone')} mobile={mobile}
    value={current.phone ? displayPhone(current.phone, mobile) : t('loginMethods.unlinked')}
    action={methodAction(t(current.phone ? 'loginMethods.changePhone' : 'loginMethods.linkPhone'), () => begin('phone'), stage !== 'idle')} />
  // An account made by phone has its number as the one way it signs in.
  const phoneOnly = (current: LoginMethodsView) => isPhoneAccount(current.email) && Boolean(current.phone)
  const showsPhone = (current: LoginMethodsView) => phoneOffered || Boolean(current.phone)
  const showsGoogle = (current: LoginMethodsView) => !phoneOnly(current) && (googleOffered || current.google)
  const cancelRow = <SettingsRow control={button(t('loginMethods.cancel'), () => { setStage('idle'); setCode(''); setPhone(''); setError('') })} />
  const changing = stage !== 'idle' && stage !== 'signout'
  const googleMethod = (current: LoginMethodsView, cannotUnlink: boolean) => <LoginMethodValue label="Google" mobile={mobile}
    value={current.google ? current.googleEmail || t('loginMethods.errors.googleEmailUnavailable') : t('loginMethods.unlinked')}
    action={current.google ? methodAction(t('loginMethods.unlinkGoogle'), () => begin('unlink'), cannotUnlink || stage !== 'idle')
      : accountGoogleAvailable() ? methodAction(t('loginMethods.linkGoogle'), () => begin('link'), stage !== 'idle') : undefined} />
  const linkedMethods = (current: LoginMethodsView) => {
    const sameEmail = current.googleEmail && current.email.toLowerCase() === current.googleEmail.toLowerCase()
    const cannotUnlink = !current.emailIdentity || !current.email || !current.googleEmail || Boolean(sameEmail)
    return <>
      {!phoneOnly(current) && emailMethod(current)}
      {showsPhone(current) && phoneMethod(current)}
      {showsGoogle(current) && googleMethod(current, cannotUnlink)}
      {current.google && sameEmail && <SettingsRow description={t('loginMethods.sameEmailNote')} />}
      {stage === 'verify' && verificationRow(current)}
      {stage === 'email' && <SettingsRow layout="field" title={<label htmlFor="account-new-email">{t('loginMethods.newEmail')}</label>} control={<div className="flex w-full flex-col gap-2">
        <input id="account-new-email" type="email" autoComplete="email" className="gg-settings-input" value={email} onChange={event => setEmail(event.target.value)} />
        {button(t('loginMethods.sendCode'), () => { void run(async controller => {
          const result = await controller.changeEmail(email)
          setEmail(result.email)
          if (result.complete) await refreshed(result.noticeSaved)
          else { setStage('email-code'); setCode(''); setConfirmation('new') }
        }) }, !email.trim())}
      </div>} />}
      {stage === 'email-code' && <SettingsRow layout="field" title={<label htmlFor="account-email-code">{t('loginMethods.code')}</label>} description={t('loginMethods.confirmEmailNote', { email })} control={<div className="flex w-full flex-col gap-2">
        <label htmlFor="account-code-source">{t('loginMethods.codeSource')}</label>
        <SettingsSelect id="account-code-source" value={confirmation} onChange={source => { setConfirmation(source); setCode('') }} options={[
          { value: 'new', label: t('loginMethods.newEmailSource', { email }) },
          { value: 'current', label: t('loginMethods.currentEmailSource', { email: current.email }) },
        ]} />
        <input id="account-email-code" className="gg-settings-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
        {button(t('loginMethods.confirmEmail'), () => { void run(async controller => {
          const result = await controller.confirmEmail(email, code, confirmation === 'new' ? email : current.email)
          if (result.complete) await refreshed(result.noticeSaved)
          else { setCode(''); setConfirmation(confirmation === 'new' ? 'current' : 'new'); setMessage(t('loginMethods.secondCode')) }
        }) }, code.length !== 6)}
      </div>} />}
      {stage === 'unlink' && <SettingsRow title={t('loginMethods.unlinkGoogle')} description={t('loginMethods.unlinkNote')}
        control={button(t('loginMethods.confirmUnlink'), () => { void run(async controller => {
          try { await controller.unlinkGoogle() }
          catch (reason) {
            setStage(controller.hasPendingUnlink() ? 'signout' : 'unlink')
            throw reason
          }
        }) })} />}
      {phoneStages(current)}
      {changing && cancelRow}
      {googlePending && <Button type="button" variant="ghost" size="sm" onClick={() => { void cancelAccountGoogle() }}>{t('loginMethods.cancelGoogle')}</Button>}
    </>
  }

  return <SettingsGroup className="gg-account-login-methods" title={t('loginMethods.title')}
    note={(methods ? showsGoogle(methods) : googleOffered) ? t(methods && showsPhone(methods) ? 'loginMethods.introWithPhone' : 'loginMethods.intro') : undefined}
    footer={<>
      {alert && <SettingsNote role="alert" tone="danger">{alert}</SettingsNote>}
      {message && <SettingsNote role="status">{message}</SettingsNote>}
      {methods?.notice && <SettingsNote>{t(`loginMethods.notices.${methods.notice.kind}`)}</SettingsNote>}
      {busy && <SettingsNote role="status">{t('loginMethods.working')}</SettingsNote>}
      {reading.state === 'value' && <RefreshFailed reading={reading} />}
    </>}>
    {!methods ? (reading.state === 'error'
      ? <SettingsRow title={t('loginMethods.email')} control={<ReadFailed kind="item" message={reading.error instanceof AccountLinkingError ? errorText(reading.error) : messageForUser(reading.error)} onRetry={reading.retry} />} />: (googleOffered ? ['email', 'google'] : ['email']).map(method => (
          <SettingsRow key={method} title={method === 'email' ? t('loginMethods.email') : 'Google'} description={<Unknown className="w-40" />} />
        ))) : linkedMethods(methods)}
    {stage === 'signout' && <SettingsRow description={t('loginMethods.unlinkNote')} control={button(t('loginMethods.retrySignOut'), () => { void run(controller => controller.finishUnlink()) })} />}
  </SettingsGroup>
}
