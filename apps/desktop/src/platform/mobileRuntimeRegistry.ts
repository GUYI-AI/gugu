import type { IOSOwnerBinding } from '../mobile/ios-runtime/iosOwnerClient'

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
export const phoneClosureQuiesceEntry = entry<OwnerTask>('quiescePhoneForAccountClosure')
export const closedPhoneOwnerQuiesceEntry = entry<OwnerTask>('quiesceClosedPhoneOwner')
