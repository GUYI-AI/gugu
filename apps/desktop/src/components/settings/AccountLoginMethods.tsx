import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { User } from '@supabase/supabase-js'
import { replica, useReplica } from '../../lib/replica'
import { Unknown } from '../ui/Unknown'
import { useTranslation } from 'react-i18next'
import { AccountLinking, AccountLinkingError, loginMethodNotice, loginMethods, type LoginMethodNotice } from '../../lib/accountLinking'
import { accountGoogleAvailable, cancelAccountGoogle, createAccountLinking } from '../../lib/accountLinkingAdapter'
import { userVisibleAuthError } from '../../lib/authErrors'
import { Button } from '../ui/Button'
import { SettingsGroup, SettingsNote, SettingsRow } from './SettingsPrimitives'
import { SettingsSelect } from './SettingsSelect'
import { RefreshFailed } from '../ui/RefreshFailed'
import { ReadFailed } from '@/components/ui/ReadFailed'
import { messageForUser } from '@/lib/userFacingError'
import { displayPhone } from '@gugu/core/shared/displayPhone'
import { CN_BUILD } from '@gugu/core/shared/region'

type Action = 'email' | 'link' | 'unlink'

type LoginMethodsView = { phone?: string; email: string; emailIdentity: boolean; google: boolean; googleEmail: string; provider: string | null; notice: LoginMethodNotice | null }

function viewOf(user: User): LoginMethodsView {
  const methods = loginMethods(user)
  // A phone account has no email of its own: its number is the one way it signs in.
  return { phone: methods.email ? '' : user.phone ?? '', email: methods.email, emailIdentity: !!methods.emailIdentity, google: !!methods.google, googleEmail: methods.googleEmail,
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
type Stage = 'idle' | 'verify' | 'email' | 'email-code' | 'unlink' | 'signout'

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
  const [methodChoice, setMethod] = useState<'email' | 'google' | null>(null)
  const [code, setCode] = useState('')
  const [email, setEmail] = useState('')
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
    } else setStage(action === 'email' ? 'email' : 'unlink')
  }
  const errorText = (reason: unknown) => reason instanceof AccountLinkingError ? t(`loginMethods.errors.${reason.code}`) : userVisibleAuthError(reason)
  const alert = error
  const button = (label: string, onClick: () => void, disabled = false) => <Button type="button" variant="ghost" size="sm" disabled={busy || disabled} onClick={onClick}>{label}</Button>

  const verificationRow = (methods: LoginMethodsView) => {
    const prefersGoogle = methodChoice === 'google' || methodChoice === null && methods.provider === 'google'
    const verificationMethod = methods.google && (prefersGoogle || !methods.emailIdentity) ? 'google' : 'email'
    return <SettingsRow layout="field" title={t('loginMethods.verifyTitle')} description={t('loginMethods.verifyNote')} control={<div className="flex w-full flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          {methods.emailIdentity && button(t('loginMethods.byEmail'), () => { setMethod('email'); setSent(false); setCode('') }, verificationMethod === 'email')}
          {methods.google && accountGoogleAvailable() && button(t('loginMethods.byGoogle'), () => { setMethod('google'); setCode('') }, verificationMethod === 'google')}
        </div>
        {verificationMethod === 'email' ? <>
          {button(t(sent ? 'loginMethods.resend' : 'loginMethods.sendCode'), () => { void run(async controller => { await controller.requestVerification(); setSent(true) }) })}
          {sent && <>
            <label htmlFor="account-verify-code">{t('loginMethods.code')}</label>
            <input id="account-verify-code" className="gg-settings-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
            {button(t('loginMethods.verify'), () => { void run(async controller => { await controller.verifyEmail(code); await verified(controller) }) }, code.length !== 6)}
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
    if (!mobile) return <SettingsRow title={label} description={current.email} control={button(actionLabel, () => begin('email'), stage !== 'idle')} />
    return <>
      <LoginMethodValue label={label} value={current.email} mobile />
      <Button className="gg-phone-settings-action" variant="ghost" size="sm" disabled={busy || stage !== 'idle'} onClick={() => begin('email')}>{actionLabel}</Button>
    </>
  }
  const phoneMethod = (stored: string) => mobile
    ? <SettingsRow title={t('loginMethods.phone')} control={<span className="gg-settings-row-value">{displayPhone(stored, true)}</span>} />
    : <SettingsRow title={t('loginMethods.phone')} description={displayPhone(stored)} />
  // The China edition offers no Google: the row is there only for an account that already has it.
  const googleMethod = (current: LoginMethodsView, cannotUnlink: boolean) => (!CN_BUILD || current.google) && <LoginMethodValue label="Google" mobile={mobile} value={current.google ? current.googleEmail || t('loginMethods.errors.googleEmailUnavailable') : t('loginMethods.unlinked')}
    action={current.google ? button(t('loginMethods.unlinkGoogle'), () => begin('unlink'), cannotUnlink || stage !== 'idle')
      : accountGoogleAvailable() ? button(t('loginMethods.linkGoogle'), () => begin('link'), stage !== 'idle') : undefined} />
  const linkedMethods = (current: LoginMethodsView) => {
    const sameEmail = current.googleEmail && current.email.toLowerCase() === current.googleEmail.toLowerCase()
    const cannotUnlink = !current.emailIdentity || !current.email || !current.googleEmail || Boolean(sameEmail)
    return <>
      {emailMethod(current)}
      {googleMethod(current, cannotUnlink)}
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
        <SettingsSelect id="account-code-source" value={confirmation} onChange={event => { setConfirmation(event.target.value as 'new' | 'current'); setCode('') }}>
          <option value="new">{t('loginMethods.newEmailSource', { email })}</option>
          <option value="current">{t('loginMethods.currentEmailSource', { email: current.email })}</option>
        </SettingsSelect>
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
      {stage !== 'idle' && stage !== 'signout' && <SettingsRow control={button(t('loginMethods.cancel'), () => { setStage('idle'); setCode(''); setError('') })} />}
      {googlePending && <Button type="button" variant="ghost" size="sm" onClick={() => { void cancelAccountGoogle() }}>{t('loginMethods.cancelGoogle')}</Button>}
    </>
  }

  if (methods?.phone) return <SettingsGroup className="gg-account-login-methods" title={t('loginMethods.title')}
    footer={reading.state === 'value' && <RefreshFailed reading={reading} />}>{phoneMethod(methods.phone)}</SettingsGroup>

  // The China edition signs in by phone, so the email and Google rows are not held open while it is read.
  if (!methods && CN_BUILD) return <SettingsGroup className="gg-account-login-methods" title={t('loginMethods.title')}>
    <SettingsRow title={t('loginMethods.phone')} description={reading.state === 'error' ? undefined : <Unknown className="w-40" />}
      control={reading.state === 'error' && <ReadFailed kind="item" message={reading.error instanceof AccountLinkingError ? errorText(reading.error) : messageForUser(reading.error)} onRetry={reading.retry} />} />
  </SettingsGroup>

  return <SettingsGroup className="gg-account-login-methods" title={t('loginMethods.title')} note={CN_BUILD ? undefined : t('loginMethods.intro')}
    footer={<>
      {alert && <SettingsNote role="alert" tone="danger">{alert}</SettingsNote>}
      {message && <SettingsNote role="status">{message}</SettingsNote>}
      {methods?.notice && <SettingsNote>{t(`loginMethods.notices.${methods.notice.kind}`)}</SettingsNote>}
      {busy && <SettingsNote role="status">{t('loginMethods.working')}</SettingsNote>}
      {reading.state === 'value' && <RefreshFailed reading={reading} />}
    </>}>
    {!methods ? (reading.state === 'error'
      ? <SettingsRow title={t('loginMethods.email')} control={<ReadFailed kind="item" message={reading.error instanceof AccountLinkingError ? errorText(reading.error) : messageForUser(reading.error)} onRetry={reading.retry} />} />: ['email', 'google'].map(method => (
          <SettingsRow key={method} title={method === 'email' ? t('loginMethods.email') : 'Google'} description={<Unknown className="w-40" />} />
        ))) : linkedMethods(methods)}
    {stage === 'signout' && <SettingsRow description={t('loginMethods.unlinkNote')} control={button(t('loginMethods.retrySignOut'), () => { void run(controller => controller.finishUnlink()) })} />}
  </SettingsGroup>
}
