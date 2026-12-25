import { androidNotificationProblem } from '@/lib/diagnostics/notificationDiagnostics'
import { rendererLogger } from '@/lib/log'
import { platform } from '@/platform'

/**
 * What a message needs to arrive, one row each on one page; only what is still missing is listed.
 * notify: 'ask' the system has not been asked; 'blocked' it refused; 'banner' it does not drop down; 'seen' this phone does
 * not tell, so the person does.
 * bg, the phone may freeze Gugu once it is left: 'ask' Android's own box; 'go' the maker's own page; 'back' the person has
 * been there and says whether it is done.
 */
export interface NotificationRows {
  notify?: 'ask' | 'blocked' | 'banner' | 'seen' | 'on'
  bg?: 'ask' | 'go' | 'back' | 'on'
}

const key = (installId: string) => `gugu.phoneNotificationSetup.v1:${encodeURIComponent(installId)}`
/** Permission belongs to the phone, not the account: once per installation, whoever signs in. */
export const notificationSetupDone = (installId: string): boolean => localStorage.getItem(key(installId)) !== null
/** Never throws: its callers have closed the page already, and a write that is refused only brings it back on the next start. */
export const finishNotificationSetup = (installId: string): void => {
  try { localStorage.setItem(key(installId), '1') }
  catch (error) { rendererLogger('actions/notificationStep').warn({ error: String(error) }, 'notification page not marked as seen') }
}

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

/** Android only: iPhones have no such thing. `askUnread`: also where only the person can say. */
export async function missingBackground(maker: PhoneMaker, askUnread = true): Promise<boolean> {
  if (!platform.systemPermissions.includes('batteryOptimization')) return false
  return askUnread && !maker.tellsBackground || await platform.checkSystemPermission('batteryOptimization') !== 'granted'
}

/** The background row as it starts: Android's own box, or the way to the maker's page. */
export const backgroundStart = (maker: PhoneMaker): 'ask' | 'go' => maker.opens === 'box' ? 'ask' : 'go'

/** The rows to open the page with by itself; null: nothing to show. Someone who had gugu before this page (`updated`) is only
 * stopped for what the phone says is off; what it cannot tell they look at from My → Notifications. */
export async function firstNotificationRows(silent: boolean, maker: PhoneMaker, updated = false): Promise<NotificationRows | null> {
  const notify = await missingNotification(silent) ?? (maker.tellsBanner || updated ? undefined : 'seen')
  const bg = await missingBackground(maker, !updated) ? backgroundStart(maker) : undefined
  return notify || bg ? { ...(notify && { notify }), ...(bg && { bg }) } : null
}
