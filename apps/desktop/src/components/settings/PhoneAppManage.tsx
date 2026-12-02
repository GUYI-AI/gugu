import type { Device } from '@gugu/core/shared/types/chat'
import { useId, useState } from 'react'
import { followLink } from '../../lib/guguLinks'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'
import { useTheme } from '@/store/theme'
import { sessionSkinClassName } from '../sessionpage/sessionSkin'
import { SessionUiTheme } from '../sessionpage/SessionUiTheme'
import { fetchInstalledApps, installedExtensions, PHONE_HOST, setAutoUpdate, useInstalledApps } from '@/session/renderer/features/extensions/installed-extensions'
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

/** Manage the current phone's App or an App on a connected computer. */
export function PhoneAppManage({ extensionId, updateVersion, gone, onClose, onViewInMarket, remote }: {
  extensionId: string
  updateVersion?: string
  gone: boolean
  onClose: () => void
  onViewInMarket?: () => void
  remote?: { host: ExtensionsHost; device: Device; devices: readonly Device[] }
}) {
  const { translate, locale } = useSessionMessages()
  const { theme } = useTheme()
  const titleId = useId()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<{ title: string; cause: string } | null>(null)
  const hostKey = remote ? remote.host.key : PHONE_HOST
  const reading = useInstalledApps(hostKey)
  if (reading.state !== 'value') return null
  const store = reading.value
  const installed = store.manifests.find(manifest => manifest.id === extensionId)
  if (!installed) return null
  const { name } = localizedManifestText(installed, locale)
  const enabled = store.isEnabled(extensionId)
  const autoUpdate = store.autoUpdates(extensionId)
  const builtIn = store.isPreinstalled(extensionId)
  const { origin, main, ...deviceSettings } = remote ? {
    api: remote.host.api, manifest: installed, origin: store.origins[extensionId],
    machine: remote.device.label || remote.device.hostname, readOnly: busy || remote.device.is_online === false,
  } : {
    api: phoneProductApi, manifest: grantableBy(installed, PHONE_CAPABILITIES), origin: phoneApps.originOf(extensionId) ?? undefined,
    main: store.mainTabOf(extensionId), readOnly: busy,
    permissionsNote: translate(builtIn ? 'extensions.permissionsNoteBuiltIn' : 'extensions.permissionsNotePhone'),
  }
  const notice: InstalledRowNotice | undefined = updateVersion
    ? { kind: 'update', version: updateVersion, releaseNotes: '' }
    : gone ? { kind: 'gone' } : undefined

  const run = async (title: string, action: () => Promise<{ success: boolean; error?: string }>) => {
    setBusy(true)
    setFailed(null)
    const fail = (cause: unknown, error = cause) => {
      log.error({ extensionId, error }, 'Phone App action failed')
      setFailed({ title, cause: messageForUser(cause) })
      return false
    }
    try {
      const result = await action()
      return result.success || fail(result.error)
    } catch (error) {
      return fail(error, String(error))
    } finally {
      setBusy(false)
    }
  }

  const switchSetting = (onPhone: () => Promise<{ success: boolean; error?: string }>, onHost: (host: ExtensionsHost) => Promise<void>) =>
    run(translate('extensions.switchFailed'), async () => {
      if (!remote) return onPhone()
      await onHost(remote.host)
      return { success: true }
    })
  const changeEnabled = (on: boolean) => switchSetting(() => phoneApps.setEnabled(extensionId, on), host => setExtensionEnabled(installed, on, host))
  const changeAutoUpdate = (on: boolean) => switchSetting(() => phoneApps.setAutoUpdate(extensionId, on), () => setAutoUpdate(hostKey, extensionId, on))
  const uninstall = () => run(translate('extensions.uninstallFailed'), async () => {
    if (!remote) return phoneApps.uninstall(extensionId)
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
  })

  const management = builtIn ? { origin: 'preinstalled' as const } : {
    origin, onToggleEnabled: (on: boolean) => void changeEnabled(on), onUninstall: () => setAsking(true),
  }
  const market: Pick<Parameters<typeof AppManagePage>[0], 'onInstallVersion' | 'onViewInMarket'> = origin === 'market' ? {
    onInstallVersion: remote ? undefined : ref => void run(translate('extensions.installFailed'), () => phoneApps.installFromMarket({ ref })),
    onViewInMarket: gone ? undefined : onViewInMarket,
  } : {}
  return (
    <Sheet fullScreenMobile onClose={onClose} testId="phone-app-manage" ariaLabel={name}>
      <div className={`${sessionSkinClassName(theme)} phone-app-product`}>
        <SessionUiTheme theme={theme} skin>
          {failed ? <SettingsNote tone="danger" role="alert" data-testid="settings-apps-failed">{failed.title}: {failed.cause}</SettingsNote> : null}
          <AppManagePage
            {...deviceSettings}
            iconDataUrl={store.appIcons[extensionId]}
            enabled={enabled}
            switching={busy}
            lifecycle={appLifecycle({ installed, enabled, preinstalled: builtIn, canOpen: Boolean(main) && !builtIn }, translate)}
            locale={locale}
            translate={translate}
            hostKey={hostKey}
            backLabel={translate('extensions.tabInstalled')}
            notice={notice}
            {...management}
            {...market}
            autoUpdate={autoUpdate === null ? undefined : { on: autoUpdate, onToggle: (on) => void changeAutoUpdate(on) }}
            onBack={onClose}
            onLifecycle={() => {
              if (!enabled) void changeEnabled(true)
              else if (main) void followLink({ kind: 'app', extensionId, tab: main.kind.slice(extensionId.length + 1), path: '', query: {}, place: null })
            }}
            onOpenExternal={url => { window.open(url, '_blank', 'noopener,noreferrer') }}
          />
        </SessionUiTheme>
      </div>
      {asking ? (
        <Sheet onClose={() => setAsking(false)} testId="settings-apps-uninstall-sheet" titleId={titleId}>
          <div className="flex min-h-0 flex-1 flex-col gap-3 !p-5">
            <div id={titleId} className="text-[length:var(--font-title)] font-semibold text-[var(--text-primary)]">{translate('extensions.uninstallConfirmTitle', { name })}</div>
            <div className="text-[length:var(--font-body)] text-[var(--text-secondary)]">{translate('extensions.uninstallConfirmDescription', { name })}</div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setAsking(false)}>{translate('common.cancel')}</Button>
              <Button data-testid="settings-apps-uninstall-confirm" disabled={busy} onClick={() => void uninstall().then((done) => {
                setAsking(false)
                if (done) onClose()
              })}>{translate('extensions.uninstallAction')}</Button>
            </div>
          </div>
        </Sheet>
      ) : null}
    </Sheet>
  )
}
