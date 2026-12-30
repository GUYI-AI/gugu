// @@@first-frame — what the renderer needs before its first frame, in one synchronous answer from main (preload asks while
// it loads, as it does for the host's system languages, host-localization.ts): this device's preferences
// (shared/device-preferences.ts) and the installation's answer if main already has it. The request carries what the old localStorage keys still hold (the one-time move); the
// answer names the keys main settled, and preload deletes exactly those.
// ❌ Nothing of an account: the window may hold no account's data (accounts in their own processes). What an account keeps
// here is read over the session host's RPC before the account is drawn (view-state-cache.ts).
import type { InstallationSnapshot } from '@gugu/core/cloud/optionalServices'
import type { DevicePreferences, StoredPreferenceName, StoredPreferenceStrings } from './device-preferences'

export const FIRST_FRAME_CHANNEL = 'first-frame:handover'

export type FirstFrameRequest = { storedPreferences: StoredPreferenceStrings }

/** Null when main had none to give (the session page backend is down, or the read failed: said by main). */
export type FirstFrameAnswer = {
  devicePreferences: DevicePreferences | null
  installation: InstallationSnapshot | null
  settled: StoredPreferenceName[]
}

/** What preload exposes on `window`; its presence is what makes a document the desktop shell. */
export const FIRST_FRAME_GLOBAL = 'guguFirstFrame'
export type FirstFrameGlobal = Omit<FirstFrameAnswer, 'settled'>

export function desktopFirstFrame(): FirstFrameGlobal | undefined {
  return typeof window === 'undefined' ? undefined : (window as Window & { [FIRST_FRAME_GLOBAL]?: FirstFrameGlobal })[FIRST_FRAME_GLOBAL]
}
