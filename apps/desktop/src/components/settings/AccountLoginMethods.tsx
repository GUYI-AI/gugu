import { useEffect, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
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

type Action = 'email' | 'link' | 'unlink'

/** What the settings rows show of the account's sign-in methods: addresses and which methods are linked, nothing more. */
type LoginMethodsView = { email: string; emailIdentity: boolean; google: boolean; googleEmail: string; provider: string | null; notice: LoginMethodNotice | null }

function viewOf(user: User): LoginMethodsView {
  const methods = loginMethods(user)
  return { email: methods.email, emailIdentity: !!methods.emailIdentity, google: !!methods.google, googleEmail: methods.googleEmail,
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

type SettingsTranslation = TFunction<'settings'>
type LoginMethod = 'email' | 'google'
type LoginMethodButton = (label: string, onClick: () => void, disabled?: boolean) => ReturnType<typeof Button>
type AccountLinkingOperation = (controller: AccountLinking) => Promise<void>
type AccountEmailChanged = (email: string) => void

function useLoginMethodForm() {
  const [stage, setStage] = useState<Stage>('idle')
  const [action, setAction] = useState<Action>('email')
  const [methodChoice, setMethod] = useState<LoginMethod | null>(null)
  const [code, setCode] = useState('')
  const [email, setEmail] = useState('')
  const [confirmation, setConfirmation] = useState<'new' | 'current'>('new')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [googlePending, setGooglePending] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  return {
    stage, action, methodChoice, code, email, confirmation, sent, busy, googlePending, error, message,
    setStage, setAction, setMethod, setCode, setEmail, setConfirmation, setSent, setBusy, setGooglePending, setError, setMessage,
  }
}

type LoginMethodForm = ReturnType<typeof useLoginMethodForm>

function loginErrorMessage(t: SettingsTranslation, reason: unknown): string {
  return reason instanceof AccountLinkingError ? t(`loginMethods.errors.${reason.code}`) : userVisibleAuthError(reason)
}

function useAccountLinkingOperations(userId: string, form: LoginMethodForm, t: SettingsTranslation) {
  const service = useRef<AccountLinking | null>(null)
  const { setStage, setBusy, setError, setMessage, setSent, setCode, busy } = form
  useEffect(() => {
    const controller = createAccountLinking(userId)
    service.current = controller
    setStage(controller.hasPendingUnlink() ? 'signout' : 'idle')
    return () => { controller.dispose(); service.current = null; void cancelAccountGoogle() }
  }, [userId, setStage])

  return async (work: AccountLinkingOperation) => {
    const controller = service.current
    if (!controller || busy) return
    setBusy(true); setError(''); setMessage('')
    try { await work(controller) }
    catch (reason) {
      setError(loginErrorMessage(t, reason))
      if (reason instanceof AccountLinkingError && reason.code === 'verifyRequired') { setStage('verify'); setSent(false); setCode('') }
      // A successful server mutation followed by a failed notice/sign-out must remain visible.
      try { await loginMethodsModel.reread() } catch { /* Preserve the operation's actionable error. */ }
    } finally { setBusy(false) }
  }
}

function loginMethodActions(
  form: LoginMethodForm,
  run: (work: AccountLinkingOperation) => Promise<void>,
  onEmailChanged: AccountEmailChanged,
  t: SettingsTranslation,
) {
  const { action, code, email, confirmation, setStage, setAction, setCode, setEmail, setConfirmation,
    setSent, setGooglePending, setError, setMessage } = form

  async function refreshed(noticeSaved = true) {
    const latest = await loginMethodsModel.reread()
    onEmailChanged(latest.email ?? '')
    setStage('idle'); setCode('')
    setMessage(t(noticeSaved ? 'loginMethods.saved' : 'loginMethods.noticeFailed'))
  }

  async function verified(controller: AccountLinking) {
    setCode('')
    if (action === 'link') {
      setGooglePending(true)
      try { await refreshed(await controller.linkGoogle()) } finally { setGooglePending(false) }
    } else setStage(action === 'email' ? 'email' : 'unlink')
  }

  return {
    begin(next: Action) { setAction(next); setStage('verify'); setSent(false); setCode(''); setError(''); setMessage('') },
    requestVerification: () => { void run(async controller => { await controller.requestVerification(); setSent(true) }) },
    verifyEmail: () => { void run(async controller => { await controller.verifyEmail(code); await verified(controller) }) },
    verifyGoogle: () => { void run(async controller => {
      setGooglePending(true)
      try { await controller.verifyGoogle(); await verified(controller) } finally { setGooglePending(false) }
    }) },
    changeEmail: () => { void run(async controller => {
      const result = await controller.changeEmail(email)
      setEmail(result.email)
      if (result.complete) await refreshed(result.noticeSaved)
      else { setStage('email-code'); setCode(''); setConfirmation('new') }
    }) },
    confirmEmail: (currentEmail: string) => { void run(async controller => {
      const result = await controller.confirmEmail(email, code, confirmation === 'new' ? email : currentEmail)
      if (result.complete) await refreshed(result.noticeSaved)
      else { setCode(''); setConfirmation(confirmation === 'new' ? 'current' : 'new'); setMessage(t('loginMethods.secondCode')) }
    }) },
    unlinkGoogle: () => { void run(async controller => {
      try { await controller.unlinkGoogle() }
      catch (reason) {
        setStage(controller.hasPendingUnlink() ? 'signout' : 'unlink')
        throw reason
      }
    }) },
    cancel: () => { setStage('idle'); setCode(''); setError('') },
    finishUnlink: () => { void run(controller => controller.finishUnlink()) },
  }
}

type LoginMethodActions = ReturnType<typeof loginMethodActions>

function loginMethodChoices(methods: LoginMethodsView, methodChoice: LoginMethod | null) {
  const method = methodChoice ?? (methods.google && (!methods.emailIdentity || methods.provider === 'google') ? 'google' : 'email')
  const verificationMethod: LoginMethod = methods.google && (method === 'google' || !methods.emailIdentity) ? 'google' : 'email'
  const sameEmail = methods.googleEmail && methods.email.toLowerCase() === methods.googleEmail.toLowerCase()
  const cannotUnlink = !methods.emailIdentity || !methods.email || !methods.googleEmail || Boolean(sameEmail)
  return { verificationMethod, sameEmail, cannotUnlink }
}

function renderVerificationRow(
  methods: LoginMethodsView,
  verificationMethod: LoginMethod,
  { sent, code, setMethod, setSent, setCode }: LoginMethodForm,
  actions: LoginMethodActions,
  t: SettingsTranslation,
  button: LoginMethodButton,
) {
  return <SettingsRow layout="field" title={t('loginMethods.verifyTitle')} description={t('loginMethods.verifyNote')} control={<div className="flex w-full flex-col gap-2">
    <div className="flex flex-wrap gap-2">
      {methods.emailIdentity && button(t('loginMethods.byEmail'), () => { setMethod('email'); setSent(false); setCode('') }, verificationMethod === 'email')}
      {methods.google && accountGoogleAvailable() && button(t('loginMethods.byGoogle'), () => { setMethod('google'); setCode('') }, verificationMethod === 'google')}
    </div>
    {verificationMethod === 'email' ? <>
      {button(t(sent ? 'loginMethods.resend' : 'loginMethods.sendCode'), actions.requestVerification)}
      {sent && <>
        <label htmlFor="account-verify-code">{t('loginMethods.code')}</label>
        <input id="account-verify-code" className="gg-settings-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
        {button(t('loginMethods.verify'), actions.verifyEmail, code.length !== 6)}
      </>}
    </> : button(t('loginMethods.byGoogle'), actions.verifyGoogle)}
  </div>} />
}

function renderNewEmailRow(
  { email, setEmail }: LoginMethodForm,
  actions: LoginMethodActions,
  t: SettingsTranslation,
  button: LoginMethodButton,
) {
  return <SettingsRow layout="field" title={<label htmlFor="account-new-email">{t('loginMethods.newEmail')}</label>} control={<div className="flex w-full flex-col gap-2">
    <input id="account-new-email" type="email" autoComplete="email" className="gg-settings-input" value={email} onChange={event => setEmail(event.target.value)} />
    {button(t('loginMethods.sendCode'), actions.changeEmail, !email.trim())}
  </div>} />
}

function renderEmailCodeRow(
  methods: LoginMethodsView,
  { email, code, confirmation, setConfirmation, setCode }: LoginMethodForm,
  actions: LoginMethodActions,
  t: SettingsTranslation,
  button: LoginMethodButton,
) {
  return <SettingsRow layout="field" title={<label htmlFor="account-email-code">{t('loginMethods.code')}</label>} description={t('loginMethods.confirmEmailNote', { email })} control={<div className="flex w-full flex-col gap-2">
    <label htmlFor="account-code-source">{t('loginMethods.codeSource')}</label>
    <SettingsSelect id="account-code-source" value={confirmation} onChange={event => { setConfirmation(event.target.value as 'new' | 'current'); setCode('') }}>
      <option value="new">{t('loginMethods.newEmailSource', { email })}</option>
      <option value="current">{t('loginMethods.currentEmailSource', { email: methods.email })}</option>
    </SettingsSelect>
    <input id="account-email-code" className="gg-settings-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
    {button(t('loginMethods.confirmEmail'), () => actions.confirmEmail(methods.email), code.length !== 6)}
  </div>} />
}

function renderLoginMethodControls(
  methods: LoginMethodsView,
  form: LoginMethodForm,
  actions: LoginMethodActions,
  t: SettingsTranslation,
  button: LoginMethodButton,
) {
  const { stage, methodChoice, googlePending } = form
  const { verificationMethod, sameEmail, cannotUnlink } = loginMethodChoices(methods, methodChoice)
  return <>
    <SettingsRow title={t('loginMethods.email')} description={methods.email} control={button(t('loginMethods.changeEmail'), () => actions.begin('email'), stage !== 'idle')} />
    <SettingsRow title="Google" description={methods.google ? methods.googleEmail || t('loginMethods.errors.googleEmailUnavailable') : t('loginMethods.unlinked')}
      control={methods.google ? button(t('loginMethods.unlinkGoogle'), () => actions.begin('unlink'), cannotUnlink || stage !== 'idle')
        : accountGoogleAvailable() ? button(t('loginMethods.linkGoogle'), () => actions.begin('link'), stage !== 'idle') : undefined} />
    {methods.google && sameEmail && <SettingsRow description={t('loginMethods.sameEmailNote')} />}
    {stage === 'verify' && renderVerificationRow(methods, verificationMethod, form, actions, t, button)}
    {stage === 'email' && renderNewEmailRow(form, actions, t, button)}
    {stage === 'email-code' && renderEmailCodeRow(methods, form, actions, t, button)}
    {stage === 'unlink' && <SettingsRow title={t('loginMethods.unlinkGoogle')} description={t('loginMethods.unlinkNote')}
      control={button(t('loginMethods.confirmUnlink'), actions.unlinkGoogle)} />}
    {stage !== 'idle' && stage !== 'signout' && <SettingsRow control={button(t('loginMethods.cancel'), actions.cancel)} />}
    {googlePending && <Button type="button" variant="ghost" size="sm" onClick={() => { void cancelAccountGoogle() }}>{t('loginMethods.cancelGoogle')}</Button>}
  </>
}

export function AccountLoginMethods({ userId, onEmailChanged }: { userId: string; onEmailChanged: AccountEmailChanged }) {
  const { t } = useTranslation('settings')
  const reading = useReplica(loginMethodsModel, [])
  const methods = reading.state === 'value' ? reading.value : null
  const form = useLoginMethodForm()
  const run = useAccountLinkingOperations(userId, form, t)
  const actions = loginMethodActions(form, run, onEmailChanged, t)
  const { busy, stage, message, error } = form
  const notice = methods?.notice ?? null
  const readError = reading.state === 'error' ? loginErrorMessage(t, reading.error) : ''
  const button = (label: string, onClick: () => void, disabled = false) => <Button type="button" variant="ghost" size="sm" disabled={busy || disabled} onClick={onClick}>{label}</Button>

  return <SettingsGroup className="gg-account-login-methods" title={t('loginMethods.title')} note={t('loginMethods.intro')}
    footer={<>
      {(error || readError) && <SettingsNote role="alert" tone="danger">{error || readError}</SettingsNote>}
      {message && <SettingsNote role="status">{message}</SettingsNote>}
      {notice && <SettingsNote>{t(`loginMethods.notices.${notice.kind}`)}</SettingsNote>}
      {busy && <SettingsNote role="status">{t('loginMethods.working')}</SettingsNote>}
      {methods && reading.state === 'value' ? <RefreshFailed reading={reading} /> : null}
    </>}>
    {!methods ? (reading.state === 'error'
      ? <SettingsRow title={t('loginMethods.email')} control={button(t('loginMethods.retry'), () => void reading.retry?.())} />
      : <>
        <SettingsRow title={t('loginMethods.email')} description={<Unknown className="w-40" />} />
        <SettingsRow title="Google" description={<Unknown className="w-40" />} />
      </>) : renderLoginMethodControls(methods, form, actions, t, button)}
    {stage === 'signout' && <SettingsRow description={t('loginMethods.unlinkNote')} control={button(t('loginMethods.retrySignOut'), actions.finishUnlink)} />}
  </SettingsGroup>
}
