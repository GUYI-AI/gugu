import { androidNotificationProblem } from '@/lib/diagnostics/notificationDiagnostics'
import { platform } from '@/platform'

/**
 * What a message needs to arrive, one page each and only what is still missing.
 * ask: the system has not been asked. blocked: it refused. banner: it does not drop down. background: the phone may freeze Gugu once it is left.
 * seen, changed: this phone does not tell, so the person does.
 */
export type NotificationStep = 'ask' | 'blocked' | 'banner' | 'seen' | 'background' | 'changed'

const key = (installId: string) => `gugu.phoneNotificationSetup.v1:${encodeURIComponent(installId)}`
/** Permission belongs to the phone, not the account: once per installation, whoever signs in. */
export const notificationSetupDone = (installId: string): boolean => localStorage.getItem(key(installId)) !== null
export const finishNotificationSetup = (installId: string): void => { localStorage.setItem(key(installId), '1') }

/**
 * @@@phone-maker - What each maker calls its battery page, and what this phone tells by itself. Names come from `devices.phoneActions.notify.maker`.
 * opens: 'app' its app page, two taps away; 'settings' the way there is written out, nothing opens it; 'box' Android's own box is enough.
 * tellsBackground: false where the maker has its own switch, which Android's battery exemption does not speak for; the person is asked.
 * The rest of tells* is asked about once unless checked.
 */
export interface PhoneMaker { id: 'oppo' | 'xiaomi' | 'huawei' | 'vivo' | null; opens: 'app' | 'settings' | 'box'; tellsBanner: boolean; tellsBackground: boolean }
const makers: readonly [RegExp, PhoneMaker][] = [
  [/^(oppo|oneplus|realme)$/i, { id: 'oppo', opens: 'app', tellsBanner: true, tellsBackground: false }],
  [/^(xiaomi|redmi|poco)$/i, { id: 'xiaomi', opens: 'app', tellsBanner: false, tellsBackground: false }],
  [/^(huawei|honor)$/i, { id: 'huawei', opens: 'settings', tellsBanner: false, tellsBackground: false }],
  [/^(vivo|iqoo)$/i, { id: 'vivo', opens: 'settings', tellsBanner: false, tellsBackground: false }],
  [/^(google|samsung)$/i, { id: null, opens: 'box', tellsBanner: true, tellsBackground: true }],
]
// One object, so that an effect keyed on the maker runs once.
const unknownMaker: PhoneMaker = { id: null, opens: 'box', get tellsBanner() { return !!platform.readBannerStyle }, tellsBackground: true }
export function phoneMaker(...names: (string | undefined)[]): PhoneMaker {
  return makers.find(([pattern]) => names.some(name => pattern.test(name ?? '')))?.[1] ?? unknownMaker
}

/** What the system says about notifications now; null: nothing known to be missing. */
export async function missingNotification(silent: boolean): Promise<'ask' | 'blocked' | 'banner' | null> {
  const permission = await platform.checkSystemPermission('notifications')
  if (permission !== 'granted') return permission === 'prompt' ? 'ask' : 'blocked'
  if (platform.readBannerStyle) return await platform.readBannerStyle() === 'none' ? 'banner' : null
  const { problem } = await androidNotificationProblem.fetch(silent)
  return problem === 'app-disabled' ? 'blocked' : problem ? 'banner' : null
}

/** Android only: iPhones have no such thing. */
export async function missingBackground(maker: PhoneMaker): Promise<boolean> {
  if (!platform.systemPermissions.includes('batteryOptimization')) return false
  return !maker.tellsBackground || await platform.checkSystemPermission('batteryOptimization') !== 'granted'
}

/** The page to open on; null: everything was given, and there is nothing to show. */
export async function firstNotificationStep(silent: boolean, maker: PhoneMaker): Promise<NotificationStep | null> {
  return await missingNotification(silent) ?? (!maker.tellsBanner ? 'seen' : await missingBackground(maker) ? 'background' : null)
}
