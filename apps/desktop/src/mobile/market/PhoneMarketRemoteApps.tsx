import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import { AppConnectionListPlaceholder } from '@/components/connections/AppConnectionHero'
import { PhoneAppManage } from '@/components/settings/PhoneAppManage'
import { SettingsNote } from '@/components/settings/SettingsPrimitives'
import { MachineConnectionEmpty, MachineConnectionNotice } from '@/components/connection/MachineConnectionNotice'
import { refreshFailure } from '@/lib/replica'
import { devicesModel } from '@/store/devicesCache'
import { AppMonogram } from '@renderer/features/apps/panel/app-monogram'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { localizedManifestText } from '@shared/extensions/catalog'
import { PhoneMarketRow } from './PhoneMarketList'
import { marketDeviceHost } from './marketDeviceHost'
import { installedApps, useInstalledApps } from '@renderer/features/apps/installed-apps'

export function PhoneMarketRemoteApps({ device, devices }: {
  device: Device
  devices: readonly Device[]
}) {
  const { t } = useTranslation('main')
  const { locale } = useSessionMessages()
  const host = useMemo(() => marketDeviceHost(device), [device])
  const hostKey = host.extensions.key
  const [selected, setSelected] = useState<string | null>(null)
  const inventory = useInstalledApps(hostKey, { read: device.is_online })
  const offline = device.is_online === false
  const error = refreshFailure(inventory)
  const showNotice = offline || Boolean(error)
  const installed = inventory.state === 'value' ? inventory.value : null
  const apps = installed?.manifests.filter(app => !installed.isPreinstalled(app.id))
  const retry = async () => {
    if (offline) await devicesModel.refresh()
    const devices = devicesModel.peek()
    if (offline && !(devices.state === 'value' && devices.value.some(row => row.device_id === device.device_id && row.is_online))) return false
    await installedApps.reread(hostKey)
    return true
  }
  if (offline && !installed) return <MachineConnectionEmpty reason={t('phoneMarket.deviceOffline')} onRetry={retry} />
  return <>
    <MachineConnectionNotice content="apps" issues={showNotice ? [{
      id: device.device_id, name: device.label || device.hostname, offline, cached: inventory.state === 'value',
    }] : []} onRetry={retry} />
    {!showNotice && inventory.state === 'unknown' && <AppConnectionListPlaceholder />}
    {apps?.map(app => {
      const name = localizedManifestText(app, locale).name
      return <PhoneMarketRow key={app.id} name={name} description={app.version}
        icon={<AppMonogram name={name} iconDataUrl={installed?.appIcons[app.id]} />}
        onOpen={() => setSelected(app.id)} testId={`phone-market-remote-app-${app.id}`} />
    })}
    {apps?.length === 0 && <SettingsNote role="status">{t('phoneMarket.noInstalled')}</SettingsNote>}
    {selected && <PhoneAppManage extensionId={selected} gone={false} onClose={() => setSelected(null)}
      remote={{ host: host.extensions, device, devices }} />}
  </>
}
