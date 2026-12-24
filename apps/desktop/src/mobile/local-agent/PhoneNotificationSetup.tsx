import '@/i18n/registerSettingsCatalog'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { useDevicePreferences } from '@/lib/devices/devicePreferences'
import { openAndroidNotificationSettings, sendTestNotification } from '@/lib/diagnostics/notificationDiagnostics'
import { askAlertPermissionNow, changeSystemPermission, useSystemPermissionStates } from '@/lib/devices/systemPermissions'
import { rendererLogger } from '@/lib/log'
import { platform } from '@/platform'
import { nativePhoneActions } from '../phone-device/nativePhoneActions'
import { NotificationPicture } from './NotificationPicture'
import { missingBackground, missingNotification, type NotificationStep, type PhoneMaker } from './notificationStep'
import '../phone-device/phone-device.css'
import './phone-notification-setup.css'

/** Whether the background page's next tap is Android's own box. A maker with its own switch: the exemption is still asked for, once, and the maker's page is the tap after. */
function useExemptionBox(maker: PhoneMaker) {
  const { states } = useSystemPermissionStates(['batteryOptimization']), [asked, setAsked] = useState(false)
  const box = maker.opens === 'box' || (!asked && !!states.batteryOptimization && states.batteryOptimization !== 'granted')
  const ask = () => { setAsked(true); return changeSystemPermission('batteryOptimization', 'prompt') }
  return [box, ask] as const
}

function mainLabel(step: NotificationStep, maker: PhoneMaker, box: boolean) {
  if (step === 'ask') return 'askMain'
  if (step !== 'background') return 'open'
  if (box) return 'allowMain'
  return maker.opens === 'app' ? 'open' : 'openSettings'
}

/** The first page of "Set up this phone", what a message needs to arrive: notifications on, their banner, and Gugu kept running in the background. The system's own box opens only from its button.
 * single: opened from one row in settings, so it ends with that one. */
export function PhoneNotificationSetup({ start, maker, single = false, onDone }: { start: NotificationStep; maker: PhoneMaker; single?: boolean; onDone: () => void }) {
  const { t } = useTranslation('settings'), k = (key: string) => t(`devices.phoneActions.notify.${key}`)
  const silent = !useDevicePreferences().chatSound, ios = !!platform.readBannerStyle
  const [step, setStep] = useState(start), [busy, setBusy] = useState(false)
  const away = useRef(false)
  const [box, askBox] = useExemptionBox(maker)

  async function run(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    try { await action() } catch (error) { rendererLogger('actions/PhoneNotificationSetup').error({ error }, 'action failed') } finally { setBusy(false) }
  }
  const background = async () => { if (!single && await missingBackground(maker)) setStep('background'); else onDone() }
  /** Without notifications the background is of no use; with them, a skipped banner still leaves it to ask. */
  const later = () => run(async () => {
    if (step !== 'background' && step !== 'changed' && await platform.checkSystemPermission('notifications') === 'granted') await background()
    else onDone()
  })
  /** On to what is still missing. A phone that cannot tell about its banner gets a test, and the person is asked. */
  async function look() {
    const missing = await missingNotification(silent)
    if (missing) return setStep(missing === 'ask' ? 'blocked' : missing)
    if (maker.tellsBanner) return background()
    await test()
  }
  async function test() { setStep((await sendTestNotification(silent)).kind === 'accepted' ? 'seen' : 'blocked') }
  // Already allowed, on a phone that cannot tell about its banner: the page opens on the question, so the test goes with it.
  const sent = useRef(false)
  useEffect(() => { if (start === 'seen' && !sent.current) { sent.current = true; void test() } }, [start]) // eslint-disable-line react-hooks/exhaustive-deps

  const turnOn = () => run(async () => {
    await askAlertPermissionNow()
    await look()
  })
  const openSettings = () => run(async () => {
    away.current = true
    if (platform.androidNotificationSettings) await openAndroidNotificationSettings(silent, step === 'blocked' ? 'app-disabled' : null)
    else await platform.openSystemPermissionSettings('notifications')
  })
  const allowBackground = () => run(async () => {
    if (maker.opens !== 'box' && !box) { away.current = true; await nativePhoneActions.openSettings({ target: maker.opens }); return }
    await askBox()
    if (!await missingBackground(maker)) onDone()
  })
  // Back from the system's settings: look again without a tap.
  const returned = async () => {
    if (step !== 'background') await look()
    else if (await missingBackground(maker)) setStep('changed') // 'granted' where it can be read, otherwise the person's word
    else onDone()
  }
  const back = useRef(returned)
  useEffect(() => { back.current = returned })
  useEffect(() => platform.subscribeAppForeground(() => {
    if (!away.current) return
    away.current = false
    void run(() => back.current())
  }, error => { rendererLogger('actions/PhoneNotificationSetup').error({ error }, 'cannot watch the return to Gugu') }), []) // eslint-disable-line react-hooks/exhaustive-deps

  const asks = step === 'seen' ? { no: () => setStep('banner'), yes: () => { void run(background) } }
    : step === 'changed' ? { no: () => setStep('background'), yes: onDone } : null
  const main = step === 'banner' || step === 'blocked' ? openSettings : step === 'background' ? allowBackground : turnOn
  const label = mainLabel(step, maker, box)
  return (
    <div className="gg-phone-setup gg-phone-notify" data-testid="phone-notification-setup" data-step={step}>
      <Button variant="ghost" className="gg-phone-notify-later" data-testid="phone-notify-later" disabled={busy} onClick={() => { void later() }}>{k('later')}</Button>
      <div className="gg-phone-setup-body">
        <NotificationPicture step={step} ios={ios} maker={maker} />
        <div className="gg-phone-notify-words" role="status">
          <h2 id="phone-agent-setup-heading" className="gg-phone-setup-heading">{k(`${step}Title`)}</h2>
          {step !== 'changed' ? <p>{k(step === 'banner' && ios ? 'bannerTextIos' : `${step}Text`)}{maker.id && step === 'background' && `\n${k(`maker.${maker.id}.how`)}`}</p>
            : maker.id && <p>{k(`maker.${maker.id}.check`)}</p>}
          {step === 'seen' && <Button variant="ghost" disabled={busy} data-testid="phone-notify-again" onClick={() => { void run(test) }}>{k('again')}</Button>}
        </div>
      </div>
      <div className="gg-phone-setup-footer"><div className="gg-phone-setup-navigation">
        {asks ? <>
          <Button variant="secondary" data-testid="phone-notify-no" onClick={asks.no}>{k(`${step}No`)}</Button>
          <Button variant="primary" disabled={busy} data-testid="phone-notify-yes" onClick={asks.yes}>{k(`${step}Yes`)}</Button>
        </> : <Button variant="primary" disabled={busy} data-testid="phone-notify-main" onClick={() => { void main() }}>{k(label)}</Button>}
      </div></div>
    </div>
  )
}
