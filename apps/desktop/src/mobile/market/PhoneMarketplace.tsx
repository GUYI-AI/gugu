import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { deviceMachines } from '@gugu/core/shared/deviceMachines'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import type { Device } from '@gugu/core/shared/types/chat'
import type { ExtensionAppDetailLink } from '@gugu/core/shared/ui/guguLink'
import { MobileAppsSection } from '@/components/settings/MobileAppsSection'
import { SettingsDetailNavigation, type SettingsDetailState } from '@/components/settings/SettingsDetailNavigation'
import { ModalBack } from '@/components/ui/ModalClose'
import { Pane, PaneHeader } from '@/components/ui/Pane'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { Sheet } from '@/components/ui/Sheet'
import { withoutCloudComputer } from '@/lib/cloudComputerDevice'
import { queryClient } from '@/lib/replica'
import { cloudSnapshotOf, useCloudComputer } from '@/lib/cloudComputer'
import { useDevicesStore } from '@/store/devicesContext'
import { PhoneMarketAgents, PhoneMarketLocalAgents } from './PhoneMarketAgents'
import { PhoneMarketConnections } from './PhoneMarketConnections'
import { PhoneMarketRemoteApps } from './PhoneMarketRemoteApps'
import { MachinePicker } from '@renderer/features/remote-hosts/machine-picker'
import { machineChoiceFromDevice } from '@renderer/features/remote-hosts/machine-choice'
import { usePanelScroll } from '@/hooks/usePanelScroll'
import { PhoneSkillInstalled, PhoneSkillMarket } from './PhoneSkillMarket'
import { lastSkillComputer } from '@renderer/features/apps/skill-market/skill-market'
import './phone-market.css'

const AREAS = ['agents', 'apps', 'connectors', 'skills'] as const
type Area = typeof AREAS[number]

interface Props {
  initialArea: Area
  appDetail?: ExtensionAppDetailLink
  onHandledAppDetail?: () => void
  showMarketTabs: boolean
  installedOpen: boolean
  onCloseInstalled(): void
}

export function PhoneMarketplace({ initialArea, appDetail, onHandledAppDetail, showMarketTabs, installedOpen, onCloseInstalled }: Props) {
  const [area, setArea] = useState(initialArea)
  const [requestedApp, setRequestedApp] = useState(() => appDetail ? { link: appDetail, installed: true } : undefined)
  useEffect(() => { if (appDetail) setRequestedApp({ link: appDetail, installed: true }) }, [appDetail])
  const { devices, phones } = useDevicesStore()
  const homeId = cloudSnapshotOf(useCloudComputer())?.deviceId ?? null
  const { desktopDevices, thisPhone } = useMemo(() => {
    const endpoints = [...devices, ...(phones ?? [])]
    const desktopDevices = deviceMachines(withoutCloudComputer(endpoints.filter(device => !isPhoneDevice(device)), homeId))
      .map(machine => machine.device)
    return { desktopDevices, thisPhone: endpoints.find(device => device.is_current_device && isPhoneDevice(device)) ?? null }
  }, [devices, phones, homeId])
  const catalogHost = desktopDevices.find(device => device.is_online) ?? desktopDevices[0] ?? null
  return <QueryClientProvider client={queryClient}>
    <div className="phone-market" data-testid="phone-market">
      <MarketAreas area={area} onAreaChange={setArea} showTabs={showMarketTabs}>
        {area === 'agents' && <PhoneMarketAgents device={catalogHost} targets={desktopDevices} installed={false} />}
        {(area === 'apps' || requestedApp) && <MobileAppsSection mode={area === 'apps' ? 'market' : 'detail'} devices={desktopDevices}
          appDetail={requestedApp?.link} openInstalledDetail={requestedApp?.installed}
          onHandledAppDetail={onHandledAppDetail} onCloseRequestedDetail={requestedApp ? () => setRequestedApp(undefined) : undefined} />}
        {area === 'connectors' && <PhoneMarketConnections mode="market" devices={desktopDevices} installedDeviceId={null} />}
        {area === 'skills' && <PhoneSkillMarket devices={desktopDevices} />}
      </MarketAreas>
    </div>
    {installedOpen && <InstalledMarket initialArea={area} devices={desktopDevices} thisPhone={thisPhone}
      onClose={onCloseInstalled} />}
  </QueryClientProvider>
}

function MarketAreas({ area, onAreaChange, showTabs = true, children }: {
  area: Area
  onAreaChange(area: Area): void
  showTabs?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation('main')
  const id = useId()
  const items = AREAS.map(value => ({ value, label: t(`phoneMarket.${value}`), panelId: `${id}-${value}` }))
  return <>
    {showTabs && <div className="phone-market-tabs">
      <SegmentedTabs items={items} value={area} onChange={onAreaChange} ariaLabel={t('settings.nav.apps')} />
    </div>}
    <div id={`${id}-${area}`} role="tabpanel" aria-label={t(`phoneMarket.${area}`)}>{children}</div>
  </>
}

function InstalledMarket({ initialArea, devices, thisPhone, onClose }: {
  initialArea: Area
  devices: readonly Device[]
  thisPhone: Device | null
  onClose(): void
}) {
  const { t } = useTranslation('main')
  const [area, setArea] = useState(initialArea)
  const [deviceId, setDeviceId] = useState(initialArea === 'skills' ? lastSkillComputer.deviceId : '')
  const [detail, setDetail] = useState<SettingsDetailState>(null)
  const selected = devices.find(device => device.device_id === deviceId) ?? (area === 'skills' ? devices[0] : undefined)
  const scope = selected?.device_id ?? (area === 'connectors' && deviceId !== 'this-phone' ? 'account' : 'this-phone')
  const selectedId = scope === 'account' ? null : selected?.device_id ?? thisPhone?.device_id ?? null
  const attachScroll = usePanelScroll(JSON.stringify([scope, area, detail?.key]))
  const back = detail ? detail.back : onClose
  return <Sheet fullScreenMobile onClose={back} ariaLabel={t('phoneMarket.installed')} testId="phone-market-installed">
    <Pane paneRole="detail" mobile className="gg-settings-detail">
      <PaneHeader mobile data-phone-header-row="" titleLevel="panel" title={detail?.title ?? t('phoneMarket.installed')}
        leading={<ModalBack label={t('settings.back')} onBack={back} />} />
      <div ref={attachScroll} className="gg-settings-body phone-market">
        {!detail && (devices.length > 0 || area === 'connectors' && thisPhone) && <div className="phone-market-device">
          {t('phoneMarket.device')}
          <MachinePicker selectedId={scope} onSelect={setDeviceId} offlineSelectable twoLineRows
            machines={[...(area === 'skills' ? [] : [{ id: 'this-phone', label: t('phoneMarket.thisPhone'), isLocal: true, isOnline: true, kind: 'phone' as const }]), ...devices.map(machineChoiceFromDevice)]}
            account={area === 'connectors' ? { id: 'account', label: t('phoneMarket.accountConnections') } : undefined} />
        </div>}
        <SettingsDetailNavigation.Provider value={setDetail}>
          <MarketAreas area={area} onAreaChange={setArea} showTabs={!detail}>
            {area === 'agents' && (selected
              ? <PhoneMarketAgents key={selected.device_id} device={selected} targets={devices} installed />
              : <PhoneMarketLocalAgents device={thisPhone} />)}
            {area === 'apps' && (selected
              ? <PhoneMarketRemoteApps key={selected.device_id} device={selected} devices={devices} />
              : <MobileAppsSection mode="installed" devices={devices} />)}
            {area === 'skills' && selected && <PhoneSkillInstalled key={selected.device_id} device={selected} devices={devices} />}
            {area === 'connectors' && <PhoneMarketConnections key={selectedId} mode="installed" devices={devices}
              installedDeviceId={selectedId} />}
          </MarketAreas>
        </SettingsDetailNavigation.Provider>
      </div>
    </Pane>
  </Sheet>
}
