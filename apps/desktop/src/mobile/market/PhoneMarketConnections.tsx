import { useState } from 'react'
import '@/lib/connection-copy'
import { useReplica } from '@/lib/replica'
import { chatChannels } from '@/components/connections/connection-replicas'
import { WechatAppConnection } from '@/components/settings/channels/WechatAppConnection'
import { useTranslation } from 'react-i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import type { ConnectionRoute } from '@gugu/core/cloud/connectionRouting'
import { connectedApps, type ConnectedApp } from '@/components/connections/connected-apps'
import { ChannelBrandIcon } from '@/components/settings/channels/ChannelBrandIcon'
import { builtinConnectionCatalog } from '@/components/connections/builtin-connection-catalog'
import { ConnectionRouteBoundary } from '@/components/connections/ConnectionRouteBoundary'
import { SettingsNote } from '@/components/settings/SettingsPrimitives'
import { useSettingsDetail } from '@/components/settings/SettingsDetailNavigation'
import { SessionSettingsSection } from '@/components/sessionpage/SessionSettingsSection'
import { PluginIcon } from '@/session/renderer/lib/components/plugin-icon'
import { PhoneMarketConnectorCatalog, type PhoneConnectorCatalogMode } from './PhoneMarketConnectorCatalog'
import { MachinePicker } from '@renderer/features/remote-hosts/machine-picker'
import { machineChoiceFromDevice } from '@renderer/features/remote-hosts/machine-choice'
import { useCapability } from '@/lib/installationCapabilities'

type Props = {
  mode: PhoneConnectorCatalogMode
  devices: readonly Device[]
  installedDeviceId: string | null
}

export function PhoneMarketConnections(props: Props) {
  return <ConnectionRouteBoundary owner={route => <OwnerMarketConnections {...props} route={route} />}
    legacy={<LegacyMarketConnections {...props} />} />
}

function OwnerMarketConnections({ route, mode, devices, installedDeviceId }: Props & { route: ConnectionRoute }) {
  const { t } = useTranslation('main')
  const [selected, setSelected] = useState<ConnectedApp | null>(null)
  const [target, setTarget] = useState<string | null>(null)
  const close = () => setSelected(null)
  const open = (app: ConnectedApp) => {
    setTarget(devices.find(device => device.is_online)?.device_id ?? null)
    setSelected(app)
  }
  useSettingsDetail(selected ? `market-connector:${selected.id}` : null, selected?.name ?? t('phoneMarket.connectors'), close)
  const deviceId = mode === 'installed' ? installedDeviceId : selected ? target : null
  return <div className="phone-market">
    {selected && mode === 'market' && devices.length > 0 && <div className="phone-market-device">
      {t('phoneMarket.device')}
      <MachinePicker selectedId={target ?? ''} onSelect={id => setTarget(id || null)} twoLineRows machines={devices.map(machineChoiceFromDevice)}
        account={{ id: '', label: t('phoneMarket.accountConnections') }} />
    </div>}
    <SessionSettingsSection section="connectors" key={JSON.stringify([selected?.id, deviceId])} context={{
      connectionRoute: route,
      connectionDeviceId: deviceId,
      initialConnectorId: selected?.id,
      panelNavigation: !!selected,
      phoneConnectorCatalog: selected ? undefined : { mode, open },
      connectOnly: mode === 'market',
    }} />
  </div>
}

/** Without the owner's connection route the phone has no machine of its own to connect on: the catalog is read-only,
 * except a connected WeChat, which is the account's (useWechatApp) and is managed from the installed list. */
function LegacyMarketConnections({ mode }: Props) {
  const { t, i18n } = useTranslation('main')
  const { t: assistant } = useTranslation('connections')
  const { t: settings } = useTranslation('settings')
  const channels = useReplica(chatChannels, [])
  const all = connectedApps(builtinConnectionCatalog(i18n.language, useCapability('cloud_computer')), channels,
    id => settings(`channels.${id}`), assistant('connectors.wechatDescription'))
  // A market is for adding connections, and WeChat takes no new ones.
  const apps = mode === 'market' ? all.filter(app => app.id !== 'wechat') : all
  const [open, setOpen] = useState(false)
  const wechat = open ? apps.find(app => app.id === 'wechat') : undefined
  useSettingsDetail(wechat ? 'market-connector:wechat' : null, wechat?.name ?? t('phoneMarket.connectors'), () => setOpen(false))
  if (wechat) return <div className="phone-market"><WechatAppConnection /></div>
  return <div className="phone-market">
    <SettingsNote role="status">{t('phoneMarket.connectOnComputer')}</SettingsNote>
    <PhoneMarketConnectorCatalog mode={mode} apps={apps} connectionKnown
      open={() => setOpen(true)} openable={app => app.id === 'wechat'}
      icon={(app, size) => app.integration ? (app.integration.icon ? <PluginIcon id={app.integration.id} icon={app.integration.icon} size={size} /> : null)
        : <ChannelBrandIcon kind="wechat" size={size} />} />
  </div>
}
