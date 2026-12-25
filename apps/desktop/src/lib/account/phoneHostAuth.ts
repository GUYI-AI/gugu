import { Capacitor, registerPlugin } from '@capacitor/core'
import type { Session } from '@supabase/supabase-js'
import { createPhoneHostAuthGate } from '../phoneHostAuthGate'
import { getRendererSession } from '../sessionPublication'
import { i18n } from '@/i18n/runtime'

type SessionResult = { data: { session: Session | null }; error: unknown }
type HostAuthResult = { available: boolean; session: Session | null; signedOut?: boolean }
const native = registerPlugin<{
  authSession(input: { action: 'get' | 'refresh' | 'sign_out'; refreshToken?: string }): Promise<HostAuthResult>
  stopHost(input: { ownerId: string; clearCredentials: boolean }): Promise<void>
}>('GuguAgent')
const ordered = createPhoneHostAuthGate()
const available = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('GuguAgent')
export const phoneHostAuthAvailable = available
let returnedSession: { sourceRefreshToken: string; session: Session } | null = null
const closedOwners = new Set<string>()
/** Local finalization after native V2 deletion; ordinary logout never sets this fence. */
export function forgetClosedPhoneHostSession(ownerId: string): void {
  closedOwners.add(ownerId)
  if (returnedSession?.session.user.id === ownerId) returnedSession = null
}
let captureAuthBarrier: () => Promise<unknown> = () => Promise.resolve()
export function setPhoneHostAuthHandoffBarrier(capture: () => Promise<unknown>): void { captureAuthBarrier = capture }

/** A coordinator budget can expire before its SDK request settles and rotates the credential.
 * The ordered gate still awaits that real request. Keep its successful response for this exact
 * source session, so transferring ownership never reuses the retired token. */
async function rememberSessionResult(work: () => Promise<SessionResult>): Promise<SessionResult> {
  const source = getRendererSession()
  const result = await work()
  const next = result.data.session
  if (!result.error && source && getRendererSession()?.refresh_token === source.refresh_token
    && next && next.user.id === source.user.id && !closedOwners.has(source.user.id)) {
    returnedSession = { sourceRefreshToken: source.refresh_token, session: next }
  }
  return result
}

export function phoneHostSessionForHandoff(current: Session): Session {
  if (closedOwners.has(current.user.id)) throw Object.assign(new Error('Original account is closed'), { code: 'closure_recovery_required' })
  const returned = returnedSession
  return returned && returned.session.user.id === current.user.id && returned.sourceRefreshToken === current.refresh_token
    ? returned.session : current
}

/** Configure must wait for any renderer refresh already in flight; afterwards Node owns refresh. */
export function withPhoneHostAuthHandoff<T>(work: () => Promise<T>): Promise<T> {
  if (!available()) return work()
  // Capture before queueing: later auth calls are queued behind this transfer and must delegate
  // to Node. Earlier calls must finish persistence/publication, not merely their SDK request.
  const admitted = captureAuthBarrier()
  return ordered(async () => { await admitted; return work() })
}

export function phoneHostGetSession(fallback: () => Promise<SessionResult>): Promise<SessionResult> {
  if (!available()) return fallback()
  return ordered(() => rememberSessionResult(async () => {
    const host = await native.authSession({ action: 'get' })
    return host.available ? { data: { session: host.session }, error: null } : fallback()
  }))
}

export function phoneHostRefreshSession(refreshToken: string, fallback: () => Promise<SessionResult>): Promise<SessionResult> {
  if (!available()) return fallback()
  return ordered(() => rememberSessionResult(async () => {
    const host = await native.authSession({ action: 'refresh', refreshToken })
    return host.available ? { data: { session: host.session }, error: null } : fallback()
  }))
}

/** `accountId`: whose sign-in is being restored. The host answers only for its own account. */
export function phoneHostRestoreSession(accountId: string | null, fallback: () => Promise<SessionResult>): Promise<SessionResult> {
  if (!available()) return fallback()
  return ordered(() => rememberSessionResult(async () => {
    const host = await native.authSession({ action: 'get' })
    // Another account's kept sign-in being taken (a switch): the host still holds the one shown.
    const another = !!accountId && !!host.session && host.session.user.id !== accountId
    return host.available && !another ? { data: { session: host.session }, error: null } : fallback()
  }))
}

/**
 * The account shown is left and stays signed in (@@@phone-sign-ins): its latest sign-in is taken from the host, which
 * renews it, to keep. Its host is then stopped, no sign-in revoked; the next account configures its own.
 * @@@ios-host-leave - on iOS `sign_out` only retires the configured host. That withdraws this phone from the account
 * with the account's own sign-in, so it has to happen here, before the next one is stored: later the native side refuses
 * it and no account's host starts again until the app restarts.
 */
export function releasePhoneHost(ownerId: string, keep: (session: Session) => Promise<void>): Promise<void> {
  if (!available()) return Promise.resolve()
  return ordered(async () => {
    const host = await native.authSession({ action: 'get' })
    if (host.available && host.session?.user.id === ownerId) await keep(host.session)
    if (Capacitor.getPlatform() === 'ios') await native.authSession({ action: 'sign_out' })
    else await native.stopHost({ ownerId, clearCredentials: true })
    returnedSession = null
  })
}

export function phoneHostSignOut(fallback: () => Promise<{ error: unknown }>): Promise<{ error: unknown; signedOutSession?: Session }> {
  // The coordinator commits RETIRED_EMPTY and publishes the local exit. Neither
  // an expired token's verification nor an offline SDK logout may block it.
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios') {
    returnedSession = null
    return Promise.resolve({ error: null })
  }
  if (!available()) return fallback()
  return ordered(async () => {
    const host = await native.authSession({ action: 'sign_out' })
    if (!host.available) {
      const result = await fallback()
      if (!result.error) returnedSession = null
      return result
    }
    if (!host.signedOut || !host.session) throw new Error(i18n.t('auth.phoneHostSignOutUnconfirmed', { ns: 'main' }))
    returnedSession = null
    return { error: null, signedOutSession: host.session }
  })
}
