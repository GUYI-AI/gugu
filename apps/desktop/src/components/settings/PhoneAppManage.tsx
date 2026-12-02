import type { Device } from '@gugu/core/shared/types/chat'
import { useId, useState, type Dispatch, type SetStateAction } from 'react'
import { followLink } from '../../lib/guguLinks'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'
import { useTheme } from '@/store/theme'
import { sessionSkinClassName } from '../sessionpage/sessionSkin'
import { SessionUiTheme } from '../sessionpage/SessionUiTheme'
import { fetchInstalledApps, installedExtensions, PHONE_HOST, setAutoUpdate, useInstalledApps, type InstalledApps } from '@/session/renderer/features/extensions/installed-extensions'
import type { ExtensionsHost } from '@renderer/features/extensions/extensions-host'
import { installedElsewhere } from '@renderer/features/extensions/installed-elsewhere'
import { setExtensionEnabled } from '@renderer/features/extensions/set-extension-enabled'
import { marketDeviceHost } from '@/mobile/market/marketDeviceHost'
import { AppManagePage } from '@/session/renderer/features/extensions/panel/app-manage-page'
import { appLifecycle } from '@/session/renderer/features/extensions/panel/app-lifecycle'
import type { InstalledRowNotice } from '@/session/renderer/features/extensions/panel/installed-extension-row'
import { useSessionMessages } from '@/session/renderer/localization/use-session-messages'
import { grantableBy } from '@/session/shared/extensions/attachment-install'
import { localizedManifestText } from '@/session/shared/extensions/catalog'
import { PHONE_CAPABILITIES, phoneApps } from '../appSlot/phoneApps'
import { Button } from '../ui/Button'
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
  remote?: { host: ExtensionsHost; device: Device; devices: readonly Device[] }
}
type RemotePhoneApp = NonNullable<PhoneAppManageProps['remote']>
type PhoneAppAction = () => Promise<{ success: boolean; error?: string }>
type FailedPhoneAppAction = { title: string; cause: string }
type Translate = ReturnType<typeof useSessionMessages>['translate']

function phoneAppManageState(store: InstalledApps, { extensionId, remote, updateVersion, gone }: PhoneAppManageProps) {
  const enabled = store.isEnabled(extensionId)
  const origin = remote ? store.origins[extensionId] : phoneApps.originOf(extensionId) ?? undefined
  const fromMarket = origin === 'market'
  const autoUpdate = store.autoUpdates(extensionId)
  const main = remote ? undefined : store.mainTabOf(extensionId)
  const builtIn = store.isPreinstalled(extensionId)
  const notice: InstalledRowNotice | undefined = updateVersion
    ? { kind: 'update', version: updateVersion, releaseNotes: '' }
    : gone ? { kind: 'gone' } : undefined
  return { enabled, origin, fromMarket, autoUpdate, main, builtIn, notice }
}

async function runPhoneAppAction(
  extensionId: string,
  title: string,
  action: PhoneAppAction,
  setBusy: Dispatch<SetStateAction<boolean>>,
  setFailed: Dispatch<SetStateAction<FailedPhoneAppAction | null>>,
) {
  setBusy(true)
  setFailed(null)
  try {
    const result = await action()
    if (!result.success) {
      log.error({ extensionId, error: result.error }, 'Phone App action failed')
      setFailed({ title, cause: messageForUser(result.error) })
    }
    return result.success
  } catch (error) {
    log.error({ extensionId, error: String(error) }, 'Phone App action failed')
    setFailed({ title, cause: messageForUser(error) })
    return false
  } finally {
    setBusy(false)
  }
}

async function uninstallRemotePhoneApp(extensionId: string, hostKey: string, remote: RemotePhoneApp) {
  const lastAnywhere = !await installedElsewhere(extensionId, remote.device.device_id, {
    devices: () => remote.devices.map(device => ({ id: device.device_id, isOnline: device.is_online })),
    installed: async deviceId => {
      if (!deviceId) {
        const phone = await fetchInstalledApps(PHONE_HOST)
        if (phone.unreadable) throw new Error('Unreadable phone App inventory')
        return phone.manifests.map(app => app.id)
      }
      // That computer's installed list, read again now (its host routes the phone's pipe to it).
      const device = remote.devices.find(one => one.device_id === deviceId)!
      return (await installedExtensions.reread(marketDeviceHost(device).extensions.key)).extensions.map(app => app.id)
    },
  })
  const result = await remote.host.api.uninstall({ extensionId, lastAnywhere })
  if (result.success) await installedExtensions.refresh(hostKey)
  return result
}

function phoneAppManageActions(
  { extensionId, remote }: PhoneAppManageProps,
  hostKey: string,
  installed: InstalledApps['manifests'][number],
  translate: Translate,
  run: (title: string, action: PhoneAppAction) => Promise<boolean>,
) {
  const changeEnabled = (on: boolean) => run(translate('extensions.switchFailed'), async () => {
    if (!remote) return phoneApps.setEnabled(extensionId, on)
    await setExtensionEnabled(installed, on, remote.host)
    return { success: true }
  })
  const changeAutoUpdate = (on: boolean) => run(translate('extensions.switchFailed'), async () => {
    if (!remote) return phoneApps.setAutoUpdate(extensionId, on)
    await setAutoUpdate(hostKey, extensionId, on)
    return { success: true }
  })
  const uninstall = () => run(translate('extensions.uninstallFailed'), remote
    ? () => uninstallRemotePhoneApp(extensionId, hostKey, remote)
    : async () => phoneApps.uninstall(extensionId))
  return { changeEnabled, changeAutoUpdate, uninstall }
}

function phoneAppPageActions(
  { extensionId, remote, gone, onViewInMarket }: PhoneAppManageProps,
  { enabled, builtIn, main, fromMarket }: ReturnType<typeof phoneAppManageState>,
  { changeEnabled }: ReturnType<typeof phoneAppManageActions>,
  translate: Translate,
  run: (title: string, action: PhoneAppAction) => Promise<boolean>,
  askToUninstall: () => void,
) {
  const onLifecycle = () => {
    if (!enabled) void changeEnabled(true)
    else if (main) void followLink({ kind: 'app', extensionId, tab: main.kind.slice(extensionId.length + 1), path: '', query: {}, place: null })
  }
  const onInstallVersion: Parameters<typeof AppManagePage>[0]['onInstallVersion'] = fromMarket && !remote
    ? (ref) => void run(translate('extensions.installFailed'), () => phoneApps.installFromMarket({ ref }))
    : undefined
  return {
    onLifecycle,
    onInstallVersion,
    onToggleEnabled: builtIn ? undefined : (on: boolean) => void changeEnabled(on),
    onViewInMarket: fromMarket && !gone ? onViewInMarket : undefined,
    onUninstall: builtIn ? undefined : askToUninstall,
  }
}

function phoneAppPagePresentation(
  remote: PhoneAppManageProps['remote'],
  installed: InstalledApps['manifests'][number],
  builtIn: boolean,
  busy: boolean,
  translate: Translate,
) {
  return {
    manifest: remote ? installed : grantableBy(installed, PHONE_CAPABILITIES),
    api: remote?.host.api ?? phoneProductApi,
    machine: remote?.device.label || remote?.device.hostname,
    readOnly: busy || remote?.device.is_online === false,
    permissionsNote: remote ? undefined : translate(builtIn ? 'extensions.permissionsNoteBuiltIn' : 'extensions.permissionsNotePhone'),
  }
}

function renderPhoneAppUninstallConfirmation(
  name: string,
  titleId: string,
  busy: boolean,
  translate: Translate,
  closeConfirmation: () => void,
  uninstall: () => Promise<boolean>,
  onClose: () => void,
) {
  return (
    <Sheet onClose={closeConfirmation} testId="settings-apps-uninstall-sheet" titleId={titleId}>
      <div className="flex min-h-0 flex-1 flex-col gap-3 !p-5">
        <div id={titleId} className="text-[length:var(--font-title)] font-semibold text-[var(--text-primary)]">{translate('extensions.uninstallConfirmTitle', { name })}</div>
        <div className="text-[length:var(--font-body)] text-[var(--text-secondary)]">{translate('extensions.uninstallConfirmDescription', { name })}</div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={closeConfirmation}>{translate('common.cancel')}</Button>
          <Button data-testid="settings-apps-uninstall-confirm" disabled={busy} onClick={() => void uninstall().then((done) => {
            closeConfirmation()
            if (done) onClose()
          })}>{translate('extensions.uninstallAction')}</Button>
        </div>
      </div>
    </Sheet>
  )
}

/**
 * An App's settings page on the phone: the desktop's page, with what this phone can manage. It has no agents and no App
 * background, and permissions are not taken back one by one here, so those hand it no action.
 */
export function PhoneAppManage(props: PhoneAppManageProps) {
  const { extensionId, onClose, remote } = props
  const { translate, locale } = useSessionMessages()
  const { theme } = useTheme()
  const titleId = useId()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<FailedPhoneAppAction | null>(null)
  const hostKey = remote?.host.key ?? PHONE_HOST
  const reading = useInstalledApps(hostKey)
  // Opened from a row of the list, so it is read; were it not (yet), nothing to manage is drawn until it is.
  const store = reading.state === 'value' ? reading.value : null
  const installed = store?.manifests.find((manifest) => manifest.id === extensionId)
  if (!store || !installed) return null
  const name = localizedManifestText(installed, locale).name
  const state = phoneAppManageState(store, props)
  const { enabled, origin, autoUpdate, main, builtIn, notice } = state
  const run = (title: string, action: PhoneAppAction) => runPhoneAppAction(extensionId, title, action, setBusy, setFailed)
  const actions = phoneAppManageActions(props, hostKey, installed, translate, run)
  const { changeAutoUpdate, uninstall } = actions
  const pageActions = phoneAppPageActions(props, state, actions, translate, run, () => setAsking(true))

  return (
    <Sheet fullScreenMobile onClose={onClose} testId="phone-app-manage" ariaLabel={name}>
      <div className={`${sessionSkinClassName(theme)} phone-app-product`}>
        <SessionUiTheme theme={theme} skin>
          {failed ? <SettingsNote tone="danger" role="alert" data-testid="settings-apps-failed">{failed.title}: {failed.cause}</SettingsNote> : null}
          <AppManagePage
            {...phoneAppPagePresentation(remote, installed, builtIn, busy, translate)}
            iconDataUrl={store.appIcons[extensionId]}
            enabled={enabled}
            switching={busy}
            lifecycle={appLifecycle({ installed, enabled, preinstalled: builtIn, canOpen: Boolean(main) && !builtIn }, translate)}
            locale={locale}
            translate={translate}
            hostKey={hostKey}
            backLabel={translate('extensions.tabInstalled')}
            notice={notice}
            origin={builtIn ? 'preinstalled' : origin}
            autoUpdate={autoUpdate === null ? undefined : { on: autoUpdate, onToggle: (on) => void changeAutoUpdate(on) }}
            onBack={onClose}
            {...pageActions}
            onOpenExternal={(url) => { window.open(url, '_blank', 'noopener,noreferrer') }}
          />
        </SessionUiTheme>
      </div>
      {asking ? renderPhoneAppUninstallConfirmation(name, titleId, busy, translate, () => setAsking(false), uninstall, onClose) : null}
    </Sheet>
  )
}
