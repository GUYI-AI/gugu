import { useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { googleLogin } from '../../lib/googleLogin'
import type { GoogleLoginFailure } from '../../lib/account/googleLoginFlow'
import { AuthDivider } from './AuthDivider'
import { GoogleMark } from './GoogleMark'
import { LoginError } from './LoginError'
import type { SignInMethod } from './signInMethods'

/** A suspended account is said the same way however it signed in. */
function googleFailureCopy(failure: Exclude<GoogleLoginFailure, 'cancelled'>) {
  return failure === 'suspended' ? 'auth.accountSuspended' as const : `auth.google.${failure}` as const
}

/** The ways to sign in other than the field below: Google, and the other ways to get a code. */
export function SignInChoices({ offersGoogle, others, busy, disabled, onGoogle, onChoose }: {
  offersGoogle: boolean
  others: SignInMethod[]
  /** A code is being sent or checked: Google waits. */
  busy: boolean
  /** A sign-in is running: the field stays as it is. */
  disabled: boolean
  onGoogle: () => void
  onChoose: (method: SignInMethod) => void
}) {
  const { t } = useTranslation('main')
  const google = useSyncExternalStore(googleLogin.subscribe, googleLogin.getSnapshot)
  const running = google.busy && google.phase !== 'failed'
  // Past the browser there is nothing left to cancel.
  const finishing = ['restoring', 'accepting'].includes(google.phase)
  const googleBlocked = busy || finishing || (google.busy && google.phase === 'failed')
  return <>
    {offersGoogle && <Button type="button" variant="secondary" size="xl" className="gugu-auth-google" disabled={googleBlocked}
        onClick={() => { onGoogle(); void (google.busy ? googleLogin.cancel() : googleLogin.start()) }}>
        <GoogleMark />{t(running && !finishing ? 'auth.google.cancel' : 'auth.google.signIn')}
    </Button>}
    {others.map(method => <Button key={method.id} type="button" variant="secondary" size="xl" className="gugu-auth-method" disabled={disabled}
        onClick={() => onChoose(method)}>{t(method.choose)}</Button>)}
    {running && <p role="status" className="gugu-auth-status">{t(google.phase === 'authorizing' ? 'auth.google.waiting' : 'auth.google.exchanging')}</p>}
    {google.failure && google.failure !== 'cancelled' && <LoginError message={t(googleFailureCopy(google.failure))} />}
    {google.notice && <LoginError message={t('auth.google.staleCallback')} />}
    {(offersGoogle || others.length > 0) && <AuthDivider />}
  </>
}
