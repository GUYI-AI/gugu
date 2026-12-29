import '@/i18n/registerSettingsCatalog'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SettingsNote, SettingsRow, Toggle } from '@/components/settings/SettingsPrimitives'
import { Sheet } from '@/components/ui/Sheet'
import { useDevicePreferences, writeDevicePreferences } from '@/lib/devices/devicePreferences'
import { changeSystemPermission, useSystemPermissionStates } from '@/lib/devices/systemPermissions'
import { openAndroidNotificationSettings } from '@/lib/diagnostics/notificationDiagnostics'
import { ChevronRight } from '@/lib/icons'
import { replica, useReplica } from '@/lib/replica'
import { rendererLogger } from '@/lib/log'
import { platform } from '@/platform'
import './phone-notification-setup.css'
import { backgroundStart, missingNotification, type NotificationRows, type PhoneMaker } from './notificationStep'
import { nativePhoneActions } from '../phone-device/nativePhoneActions'
import { PhoneNotificationSetup } from './PhoneNotificationSetup'
import { usePhoneMaker } from './usePhoneMaker'

/** How a chat message shows on this phone, read again on every return to Gugu. */
const phoneNotificationStyle = replica({
  name: 'phoneNotificationStyle', scope: 'device',
  read: async (_device, silent: boolean) => {
    const channel = await platform.androidNotificationSettings?.read(silent)
    return { banner: await missingNotification(silent) === null, vibrates: channel?.vibrates, sounds: channel?.sounds }
  },
  watch: { start: () => platform.subscribeAppForeground(() => { void phoneNotificationStyle.refresh() }, () => undefined) },
})

type Value = 'on' | 'off' | 'look' | undefined
type States = ReturnType<typeof useSystemPermissionStates>['states']
type Style = { banner: boolean; vibrates?: boolean; sounds?: boolean } | undefined

const onOff = (on: boolean | undefined): Value => on === undefined ? undefined : on ? 'on' : 'off'

/** What each row can truthfully say; 'look': the system does not tell, the row opens the question. */
function rowValues(states: States, style: Style, maker: PhoneMaker | null) {
  const allowed = states.notifications === undefined ? undefined : states.notifications === 'granted'
  const banner = (): Value => !style || !maker ? undefined : !style.banner ? 'off' : maker.tellsBanner ? 'on' : 'look'
  const background = (): Value => !maker || states.batteryOptimization === undefined ? undefined : !maker.tellsBackground ? 'look' : onOff(states.batteryOptimization === 'granted')
  return { allowed, allow: onOff(allowed), banner: allowed === false ? 'off' as const : banner(), background: background(), vibration: allowed === false ? 'off' as const : onOff(style?.vibrates) }
}

/** Each opens where its row is changed; the rows are read again afterwards. */
function useRowActions(silent: boolean, maker: PhoneMaker | null, states: States, refresh: () => Promise<unknown>) {
  const [failed, setFailed] = useState(false)
  const run = async (action: () => Promise<unknown>) => {
    setFailed(false)
    try { if (await action() === false) setFailed(true) } catch (error) { setFailed(true); rendererLogger('actions/PhoneNotificationRows').error({ error }, 'action failed') }
    await Promise.all([refresh(), phoneNotificationStyle.refresh()])
  }
  const allow = () => run(async () => {
    if (states.notifications === 'prompt' || !platform.androidNotificationSettings) return changeSystemPermission('notifications', states.notifications ?? 'unreadable')
    return openAndroidNotificationSettings(silent, 'app-disabled')
  })
  const openStyle = () => run(async () => {
    if (!platform.androidNotificationSettings) return platform.openSystemPermissionSettings('notifications')
    return openAndroidNotificationSettings(silent)
  })
  const openBackground = () => run(async () => {
    if (maker && maker.opens !== 'box') await nativePhoneActions.openSettings({ target: maker.opens })
    else return changeSystemPermission('batteryOptimization', states.batteryOptimization ?? 'unreadable')
  })
  return { failed, allow, openStyle, openBackground }
}

/** Everything a message needs from this phone, in one place. Each row says what really happens and opens where it is changed; what is missing opens the first-run page with that one row. */
export function PhoneNotificationRows() {
  const { t } = useTranslation('settings'), k = (key: string) => t(`devices.phoneActions.notify.rows.${key}`)
  const { chatSound } = useDevicePreferences(), silent = !chatSound
  const maker = usePhoneMaker()
  const { states, refresh } = useSystemPermissionStates(['notifications', 'batteryOptimization'])
  const reading = useReplica(phoneNotificationStyle, [silent]), style = reading.state === 'value' ? reading.value : undefined
  const [guide, setGuide] = useState<NotificationRows | null>(null)
  useEffect(() => { if (!guide) { void refresh(); void phoneNotificationStyle.refresh() } }, [guide, refresh])
  const { failed, allow, openStyle, openBackground } = useRowActions(silent, maker, states, refresh)
  const value = rowValues(states, style, maker), refused = value.allowed === false

  const row = (id: string, shown: Value, open: () => void) => <SettingsRow key={id} className="gg-phone-notify-row" data-testid={`phone-notify-row-${id}`} data-value={shown}
    title={k(id)} description={id === 'banner' || id === 'background' ? k(`${id}Text`) : undefined} onClick={open}
    control={<><span className="gg-settings-row-value">{shown ? k(shown) : '…'}</span><ChevronRight className="size-4" aria-hidden="true" /></>} />
  const change = () => { void (refused ? allow() : openStyle()) }
  const banner = () => { if (refused || value.banner === 'on') change(); else if (value.banner) setGuide({ notify: value.banner === 'look' ? 'seen' : 'banner' }) }
  const background = () => { if (value.background === 'on') void openBackground(); else if (value.background && maker) setGuide({ bg: backgroundStart(maker) }) }
  // Sound is Gugu's own switch, but the system can keep it quiet: then it is off, and turning it on goes there.
  const muted = chatSound && (refused || style?.sounds === false)
  return <>
    {row('allow', value.allow, () => { void allow() })}
    {row('banner', value.banner, banner)}
    {platform.systemPermissions.includes('batteryOptimization') && row('background', value.background, background)}
    <SettingsRow className="gg-phone-notify-row" title={t('settings.general.notificationsSound', { ns: 'main' })} control={<Toggle checked={chatSound && !muted} ariaLabel={t('settings.general.notificationsSoundAria', { ns: 'main' })}
      onChange={on => { if (muted) change(); else writeDevicePreferences({ chatSound: on }) }} />} />
    {platform.androidNotificationSettings && row('vibration', value.vibration, change)}
    {failed && <SettingsNote role="alert" tone="danger">{t('settings.permissions.settingsUnreachable', { ns: 'main', name: t('settings.permissions.notifications', { ns: 'main' }) })}</SettingsNote>}
    {guide && maker && <Sheet onClose={() => setGuide(null)} ariaLabel={k('guide')} titleId="phone-agent-setup-heading" fullScreenMobile focusFrame testId="phone-notify-guide">
      <PhoneNotificationSetup start={guide} maker={maker} onDone={() => setGuide(null)} /></Sheet>}
  </>
}
