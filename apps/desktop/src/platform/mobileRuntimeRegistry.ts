import type { IOSOwnerBinding } from '../mobile/ios-runtime/iosOwnerClient'
import type { phonePageSignIns } from '../lib/account/phonePageSignIns'
import type { AppPlatform } from './types'

// The phone runtimes (iOS owner publication, Android push, phone device) import the platform layer, so the platform and
// the session coordinator must not import them back. Each runtime registers here, when its module is evaluated, the entry
// point they call into. Every caller runs only on a phone, whose one renderer entry (main.tsx) reaches those runtime
// modules through static imports only, so each entry is registered before anything can call it.
function entry<T>(name: string) {
  let value: T | null = null
  return {
    register(next: T): void { value = next },
    get(): T {
      if (value === null) throw new Error(`Mobile runtime entry is not registered: ${name}`)
      return value
    },
  }
}

type OwnerTask = (ownerId: string) => Promise<void>

export const iosOwnerSnapshotEntry = entry<() => { status: string; binding: IOSOwnerBinding | null }>('iosOwnerSnapshot')
export const androidPushSignOutEntry = entry<OwnerTask>('prepareAndroidPushSignOut')
/** The account shown gives up its push registration and stays signed in (@@@phone-sign-ins). */
export const androidPushReleaseEntry = entry<() => Promise<void>>('releaseAndroidPush')
export const iosPushReleaseEntry = entry<() => Promise<void>>('releaseIOSPush')
export const phoneSignInsEntry = entry<typeof phonePageSignIns>('phonePageSignIns')
/** Moves the app to a kept account's server and shows it there (mobile/own-server, @@@phone-move). */
export const phoneServerMoveEntry = entry<(accountId: string, server: string | null) => Promise<void>>('phoneServerMove')
export const phoneClosureQuiesceEntry = entry<OwnerTask>('quiescePhoneForAccountClosure')
export const closedPhoneOwnerQuiesceEntry = entry<OwnerTask>('quiesceClosedPhoneOwner')

/** Both phone platforms keep their accounts' sign-ins the same way (lib/account/phonePageSignIns.ts). */
export const phonePageSignInPlatform: Pick<AppPlatform, 'listPageSignIns' | 'describePageSignIn' | 'openPageSignIn' | 'renewPageSignIn' | 'keepPageSignIn' | 'forgetPageSignIn' | 'lostPageSignIn' | 'leavePageSignIn' | 'moveToPageSignIn' | 'arrivingPageSignIn'> = {
  listPageSignIns: () => phoneSignInsEntry.get().list(),
  describePageSignIn: (accountId, space) => phoneSignInsEntry.get().describe(accountId, space),
  openPageSignIn: accountId => phoneSignInsEntry.get().open(accountId),
  renewPageSignIn: (accountId, tokens) => phoneSignInsEntry.get().renewed(accountId, tokens),
  keepPageSignIn: session => phoneSignInsEntry.get().keep(session),
  forgetPageSignIn: accountId => phoneSignInsEntry.get().forget(accountId),
  lostPageSignIn: (accountId, disabled) => phoneSignInsEntry.get().lost(accountId, disabled),
  leavePageSignIn: session => phoneSignInsEntry.get().leave(session),
  moveToPageSignIn: (accountId, server) => phoneServerMoveEntry.get()(accountId, server),
  arrivingPageSignIn: () => phoneSignInsEntry.get().arriving(),
}
