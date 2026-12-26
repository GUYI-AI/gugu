import '@/i18n/registerSettingsCatalog'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SettingsNote } from '@/components/settings/SettingsPrimitives'
import { Button } from '@/components/ui/Button'
import { useDevicePreferences } from '@/lib/devices/devicePreferences'
import { openAndroidNotificationSettings, sendTestNotification } from '@/lib/diagnostics/notificationDiagnostics'
import { askAlertPermissionNow, changeSystemPermission } from '@/lib/devices/systemPermissions'
import { Check } from '@/lib/icons'
import { rendererLogger } from '@/lib/log'
import { platform } from '@/platform'
import { nativePhoneActions } from '../phone-device/nativePhoneActions'
import { NotificationPicture } from './NotificationPicture'
import { missingBackground, missingNotification, type NotificationRows, type PhoneMaker } from './notificationStep'
import '../phone-device/phone-device.css'
import './phone-notification-setup.css'

const ids = ['notify', 'bg'] as const
type Id = typeof ids[number]
interface Act { id: string; label: string; run: () => void }

/** How long the last tick stays before the page leaves by itself. */
const DONE_HOLD_MS = 900

/** The phone's side of each row: what its buttons do, and what is read again after the person comes back from settings. */
function useNotificationRows(start: NotificationRows, maker: PhoneMaker) {
  const silent = !useDevicePreferences().chatSound
  const [rows, setRows] = useState(start), [busy, setBusy] = useState(false)
  const away = useRef<Id | null>(null)
  const [unopened, setUnopened] = useState<Id | null>(null)
  const put = (next: NotificationRows) => setRows(current => ({ ...current, ...next }))

  async function run(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    try { await action() } catch (error) { rendererLogger('actions/PhoneNotificationSetup').error({ error }, 'action failed') } finally { setBusy(false) }
  }
  /** A phone that cannot tell about its banner gets a test, and the person is asked. */
  async function test() { put({ notify: (await sendTestNotification(silent)).kind === 'accepted' ? 'seen' : 'blocked' }) }
  async function look() {
    const missing = await missingNotification(silent)
    if (missing) return put({ notify: missing === 'ask' ? 'blocked' : missing })
    if (maker.tellsBanner) return put({ notify: 'on' })
    await test()
  }
  // Already allowed, on a phone that cannot tell about its banner: the row opens on the question, so the test goes with it.
  const sent = useRef(false)
  useEffect(() => { if (start.notify === 'seen' && !sent.current) { sent.current = true; void run(test) } }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const allowNotifications = () => run(async () => {
    await askAlertPermissionNow()
    await look()
  })
  /** A settings page that does not open is said on the page: nothing else on screen would change. */
  const goTo = (id: Id, open: () => Promise<unknown>) => run(async () => {
    setUnopened(null)
    away.current = id
    let opened = false
    try { opened = await open() !== false } finally { if (!opened) { away.current = null; setUnopened(id) } }
  })
  const openNotificationSettings = () => goTo('notify', () => platform.androidNotificationSettings
    ? openAndroidNotificationSettings(silent, rows.notify === 'blocked' ? 'app-disabled' : null)
    : platform.openSystemPermissionSettings('notifications'))
  const allowBackground = () => run(async () => {
    await changeSystemPermission('batteryOptimization', 'prompt')
    if (!await missingBackground(maker)) put({ bg: 'on' })
  })
  const openMakerPage = async () => {
    const target = maker.opens
    if (target !== 'box') await goTo('bg', () => nativePhoneActions.openSettings({ target }))
  }
  /** The maker's switch cannot be read, so the person's word ticks the row; Android's exemption is asked for with it. */
  const sayDone = () => run(async () => {
    if (await platform.checkSystemPermission('batteryOptimization') !== 'granted') await changeSystemPermission('batteryOptimization', 'prompt')
    put({ bg: 'on' })
  })

  // Back from the system's settings: look again without a tap.
  const returned = () => {
    const from = away.current
    away.current = null
    if (from === 'bg') put({ bg: 'back' })
    else if (from === 'notify') void run(look)
  }
  const back = useRef(returned)
  useEffect(() => { back.current = returned })
  useEffect(() => platform.subscribeAppForeground(() => back.current(),
    error => { rendererLogger('actions/PhoneNotificationSetup').error({ error }, 'cannot watch the return to Gugu') }), [])

  const buttons = (id: Id): Act[] => {
    if (id === 'bg') {
      if (rows.bg === 'ask') return [{ id: 'allow', label: 'allowMain', run: () => void allowBackground() }]
      const go: Act = { id: 'open', label: 'open', run: () => void openMakerPage() }
      return rows.bg === 'back' ? [go, { id: 'done', label: 'changedYes', run: () => void sayDone() }] : [go]
    }
    if (rows.notify === 'ask') return [{ id: 'allow', label: 'allowMain', run: () => void allowNotifications() }]
    if (rows.notify === 'seen') return [
      { id: 'no', label: 'seenNo', run: () => put({ notify: 'banner' }) },
      { id: 'yes', label: 'seenYes', run: () => put({ notify: 'on' }) },
    ]
    return [{ id: 'open', label: 'open', run: () => void openNotificationSettings() }]
  }
  return { rows, busy, buttons, unopened }
}

/** "Set up this phone", what a message needs to arrive: one page, one row for each thing still missing when it opened. A row
 * is ticked where it stands, and the page leaves once all are. The system's own box opens only from a row's button. */
export function PhoneNotificationSetup({ start, maker, onDone }: { start: NotificationRows; maker: PhoneMaker; onDone: () => void }) {
  const { t } = useTranslation('settings'), k = (key: string) => t(`devices.phoneActions.notify.${key}`)
  const { rows, busy, buttons, unopened } = useNotificationRows(start, maker)
  const listed = ids.filter(id => rows[id])
  const next = listed.find(id => rows[id] !== 'on')
  const finish = useRef(onDone)
  useEffect(() => { finish.current = onDone })
  useEffect(() => {
    if (next) return
    const timer = setTimeout(() => finish.current(), DONE_HOLD_MS)
    return () => clearTimeout(timer)
  }, [next])

  const line = (id: Id): string | null => {
    // A maker's way stays under its row once ticked: the rows keep their heights.
    if (id === 'bg') return maker.id ? k(`maker.${maker.id}.how`) : null
    const notify = rows.notify
    return notify === 'blocked' || notify === 'banner' || notify === 'seen' ? k(`line.${notify}`) : null
  }
  return (
    <div className="gg-phone-setup gg-phone-notify" data-testid="phone-notification-setup">
      <Button variant="ghost" className="gg-phone-notify-later" data-testid="phone-notify-later" onClick={onDone}>{k('later')}</Button>
      <div className="gg-phone-setup-body">
        <div className="gg-phone-notify-top">
          <NotificationPicture key={rows.notify === 'on' ? 'on' : 'off'} />
          <h2 id="phone-agent-setup-heading" className="gg-phone-setup-heading">{k('askTitle')}</h2>
        </div>
        <div role="status">{listed.map(id => {
          const acts = rows[id] === 'on' ? null : buttons(id), small = line(id)
          return (
            <div key={id} className="gg-phone-notify-item" data-testid={`phone-notify-item-${id}`} data-value={rows[id]}>
              <span><b>{k(id === 'bg' ? 'backgroundRow' : 'notifyRow')}</b>{small && <small>{small}</small>}</span>
              <div className="gg-phone-notify-acts" data-wide={(id === 'bg' && !!maker.id) || rows[id] === 'seen' || undefined}>
                {acts ? acts.map((act, index) => (
                  // Black for one button on the page: the last one of the first row that is not ticked.
                  <Button key={act.id} variant={id === next && index === acts.length - 1 ? 'primary' : 'secondary'} disabled={busy}
                    data-testid={`phone-notify-${id}-${act.id}`} onClick={act.run}>{k(act.label)}</Button>
                )) : <i className="gg-phone-notify-tick" role="img" aria-label={k('rows.on')}><Check size={14} /></i>}
              </div>
            </div>
          )
        })}</div>
        {unopened && <SettingsNote role="alert" tone="danger">{t('settings.permissions.settingsUnreachable', { ns: 'main',
          name: unopened === 'bg' ? k('backgroundRow') : t('settings.permissions.notifications', { ns: 'main' }) })}</SettingsNote>}
      </div>
    </div>
  )
}
