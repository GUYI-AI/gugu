import { useState } from 'react'
import '@/lib/connection-copy'
import { UNKNOWN } from '@/lib/replica'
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

/** Without the owner's connection route the phone has no machine of its own to connect on: the catalog read-only. */
function LegacyMarketConnections({ mode }: Props) {
  const { t } = useTranslation('main')
  return mode === 'market' ? <ReadOnlyConnectorCatalog />
    : <SettingsNote role="status">{t('phoneMarket.assistantRequired')}</SettingsNote>
}

function ReadOnlyConnectorCatalog() {
  const { t, i18n } = useTranslation('main')
  const { t: assistant } = useTranslation('connections')
  const { t: settings } = useTranslation('settings')
  const apps = connectedApps(builtinConnectionCatalog(i18n.language, useCapability('cloud_computer')), UNKNOWN,
    id => settings(`channels.${id}`), assistant('connectors.wechatDescription'))
  return <div className="phone-market">
    <SettingsNote role="status">{t('phoneMarket.assistantRequired')}</SettingsNote>
    <PhoneMarketConnectorCatalog mode="market" apps={apps} connectionKnown={false}
      icon={(app, size) => app.integration ? (app.integration.icon ? <PluginIcon id={app.integration.id} icon={app.integration.icon} size={size} /> : null)
        : <ChannelBrandIcon kind="wechat" size={size} />} />
  </div>
}
