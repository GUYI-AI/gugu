import type { Device } from '@gugu/core/shared/types/chat'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { followLink } from '../../lib/guguLinks'
import { rendererLogger } from '@/lib/log'
import { redactAll } from '@gugu/session-shared/logger'
import { messageForUser } from '@/lib/userFacingError'
import { useTheme } from '@/store/theme'
import { sessionSkinClassName } from '../sessionpage/sessionSkin'
import { SessionUiTheme } from '../sessionpage/SessionUiTheme'
import { fetchInstalledApps, installedApps, PHONE_HOST, setAutoUpdate, useInstalledApps } from '@/session/renderer/features/apps/installed-apps'
import type { AppsHost } from '@renderer/features/apps/apps-host'
import { installedElsewhere } from '@renderer/features/apps/installed-elsewhere'
import { setAppEnabled } from '@renderer/features/apps/set-app-enabled'
import { marketDeviceHost } from '@/mobile/market/marketDeviceHost'
import { AppManagePage } from '@/session/renderer/features/apps/panel/app-manage-page'
import { appLifecycle } from '@/session/renderer/features/apps/panel/app-lifecycle'
import type { InstalledRowNotice } from '@/session/renderer/features/apps/panel/installed-app-row'
import { useSessionMessages } from '@/session/renderer/localization/use-session-messages'
import { grantableBy } from '@/session/shared/extensions/attachment-install'
import { localizedManifestText } from '@/session/shared/extensions/catalog'
import { PHONE_CAPABILITIES, phoneApps } from '../appSlot/phoneApps'
import { Button } from '../ui/Button'
import { refreshFailure, retryOf } from '@/lib/replica'
import { AskSheet, AskText } from '../ui/Ask'
import { Sheet } from '../ui/Sheet'
import { SettingsNote } from './SettingsPrimitives'
import { phoneProductApi } from './phoneMarketPage'

const log = rendererLogger('settings/phone-app-manage')

type PhoneAppManageProps = {
  extensionId: string
  updateVersion?: string
  gone: boolean
  onClose: () => void
  onViewInMarket?: () => void
  remote?: { host: AppsHost; device: Device; devices: readonly Device[] }
}
type PhoneAppAction = () => Promise<{ success: boolean; error?: string }>

function useManagedAppInventory(hostKey: string, appId: string, onClose: () => void) {
  const reading = useInstalledApps(hostKey)
  const store = reading.state === 'value' ? reading.value : null
  const installed = store?.manifests.find((manifest) => manifest.id === appId)
  const failedRead = refreshFailure(reading) || store?.unreadable
  const missing = reading.state === 'value' && !reading.stale && !reading.previous && !failedRead && !installed
  useEffect(() => { if (missing) onClose() }, [missing, onClose])
  return { reading, store, installed, failedRead }
}

/**
 * An App's settings page on the phone: the desktop's page, with what this phone can manage. It has no agents and no App
 * background, and permissions are not taken back one by one here, so those hand it no action.
 */
export function PhoneAppManage({ extensionId: appId, onClose, remote, gone, onViewInMarket, updateVersion }: PhoneAppManageProps) {
  const { translate, locale } = useSessionMessages()
  const { t } = useTranslation('common')
  const { theme } = useTheme()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<{ title: string; cause: string } | null>(null)
  const hostKey = remote?.host.key ?? PHONE_HOST
  const { reading, store, installed, failedRead } = useManagedAppInventory(hostKey, appId, onClose)
  const renderReadFailure = () => {
    const retry = store?.unreadable && !remote
      ? () => { void phoneApps.reload().catch(error => log.warn({ error: redactAll(String(error)) }, 'Phone Apps retry failed')) }
      : retryOf(reading)
    return <Sheet onClose={onClose} testId="phone-app-manage-missing" ariaLabel={translate('apps.tabInstalled')} mobileFitContent>
      <SettingsNote tone="danger" role="alert">{translate('apps.loadFailed')} {retry && <Button onClick={retry}>{translate('apps.retry')}</Button>}</SettingsNote>
      <Button variant="ghost" onClick={onClose}>{translate('common.back')}</Button>
    </Sheet>
  }
  if (failedRead) return renderReadFailure()
  if (!store || !installed) return null
  const name = localizedManifestText(installed, locale).name
  const enabled = store.isEnabled(appId)
  const origin = remote ? store.origins[appId] : phoneApps.originOf(appId) ?? undefined
  const fromMarket = origin === 'market'
  const autoUpdate = store.autoUpdates(appId)
  const main = remote ? undefined : store.mainTabOf(appId)
  const builtIn = store.isPreinstalled(appId)
  const withheld = store.withheld(appId) ?? undefined
  const notice: InstalledRowNotice | undefined = updateVersion
    ? { kind: 'update', version: updateVersion, releaseNotes: '' } : gone ? { kind: 'gone' } : undefined

  async function run(title: string, action: PhoneAppAction) {
    setBusy(true)
    setFailed(null)
    try {
      const result = await action()
      if (!result.success) {
        log.error({ extensionId: appId, error: result.error }, 'Phone App action failed')
        setFailed({ title, cause: messageForUser(result.error) })
      }
      return result.success
    } catch (error) {
      log.error({ extensionId: appId, error: String(error) }, 'Phone App action failed')
      setFailed({ title, cause: messageForUser(error) })
      return false
    } finally {
      setBusy(false)
    }
  }

  const switchSetting = (phone: PhoneAppAction, computer: (host: AppsHost) => Promise<unknown>) =>
    run(translate('apps.switchFailed'), async () => {
      if (!remote) return phone()
      await computer(remote.host)
      return { success: true }
    })
  const changeEnabled = (on: boolean) => switchSetting(() => phoneApps.setEnabled(appId, on), host => setAppEnabled(installed, on, host))
  const changeAutoUpdate = (on: boolean) => switchSetting(() => phoneApps.setAutoUpdate(appId, on), () => setAutoUpdate(hostKey, appId, on))

  const uninstall = () => run(translate('apps.uninstallFailed'), async () => {
    if (!remote) return phoneApps.uninstall(appId)
    const lastAnywhere = !await installedElsewhere(appId, remote.device.device_id, {
      devices: () => remote.devices.map(device => ({ id: device.device_id, isOnline: device.is_online })),
      installed: async deviceId => {
        if (!deviceId) {
          const phone = await fetchInstalledApps(PHONE_HOST)
          if (phone.unreadable) throw new Error('Unreadable phone App inventory')
          return phone.manifests.map(app => app.id)
        }
        // That computer's installed list, read again now (its host routes the phone's pipe to it).
        const device = remote.devices.find(one => one.device_id === deviceId)!
        return (await installedApps.reread(marketDeviceHost(device).extensions.key)).extensions.map(app => app.id)
      },
    })
    const result = await remote.host.api.uninstall({ extensionId: appId, lastAnywhere })
    if (result.success) await installedApps.refresh(hostKey)
    return result
  })

  const onLifecycle = () => {
    if (!enabled) void changeEnabled(true)
    // The App's page is a full screen of its own, under this one: this one closes, or nothing changes on screen.
    else if (main && followLink({ kind: 'app', extensionId: appId, tab: main.kind.slice(appId.length + 1), path: '', query: {}, place: null })) onClose()
  }
  const onInstallVersion: Parameters<typeof AppManagePage>[0]['onInstallVersion'] = fromMarket && !remote && !withheld
    ? ref => void run(translate('apps.installFailed'), () => phoneApps.installFromMarket({ ref })) : undefined

  const closeConfirmation = () => setAsking(false)
  const renderPhoneAppUninstallConfirmation = () => <AskSheet
    onClose={closeConfirmation} testId="settings-apps-uninstall-sheet" title={translate('apps.uninstallConfirmTitle', { name })}
    actions={<>
      <Button onClick={closeConfirmation}>{translate('common.cancel')}</Button>
      <Button variant="danger" data-testid="settings-apps-uninstall-confirm" disabled={busy} onClick={() => void uninstall().then((done) => {
        closeConfirmation()
        if (done) onClose()
      })}>{translate('apps.uninstallAction')}</Button>
    </>}>
    <AskText>{translate('apps.uninstallConfirmDescription', { name })}</AskText>
  </AskSheet>

  const phoneAppPagePresentation = () => <AppManagePage
    manifest={remote ? installed : grantableBy(installed, PHONE_CAPABILITIES)}
    api={remote?.host.api ?? phoneProductApi}
    machine={remote?.device.label || remote?.device.hostname}
    readOnly={busy || remote?.device.is_online === false}
    readOnlyReason={remote?.device.is_online === false ? t('connection.computerOffline') : undefined}
    permissionsNote={remote ? undefined : translate(builtIn ? 'apps.permissionsNoteBuiltIn' : 'apps.permissionsNotePhone')}
    iconDataUrl={store.appIcons[appId]} enabled={enabled} withheld={withheld} switching={busy}
    lifecycle={appLifecycle({ installed, enabled, withheld, preinstalled: builtIn, canOpen: Boolean(main) && !builtIn }, translate)}
    locale={locale} translate={translate} hostKey={hostKey}
    backLabel={translate('apps.tabInstalled')} notice={notice} origin={builtIn ? 'preinstalled' : origin}
    autoUpdate={autoUpdate === null ? undefined : { on: autoUpdate, onToggle: (on) => void changeAutoUpdate(on) }}
    onBack={onClose} onLifecycle={onLifecycle} onInstallVersion={onInstallVersion}
    onToggleEnabled={store.canSwitch(appId) ? (on) => void changeEnabled(on) : undefined}
    onViewInMarket={fromMarket && !gone ? onViewInMarket : undefined}
    onUninstall={builtIn ? undefined : () => setAsking(true)}
    onOpenExternal={(url) => { window.open(url, '_blank', 'noopener,noreferrer') }}
  />

  return <Sheet fullScreenMobile onClose={onClose} testId="phone-app-manage" ariaLabel={name}>
    <div className={`${sessionSkinClassName(theme)} phone-app-product`}>
      <SessionUiTheme theme={theme} skin>
        {failed ? <SettingsNote tone="danger" role="alert" data-testid="settings-apps-failed">{failed.title}: {failed.cause}</SettingsNote> : null}
        {phoneAppPagePresentation()}
      </SessionUiTheme>
    </div>
    {asking ? renderPhoneAppUninstallConfirmation() : null}
  </Sheet>
}
