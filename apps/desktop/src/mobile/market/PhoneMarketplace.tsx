import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { deviceMachines } from '@gugu/core/shared/deviceMachines'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import type { Device } from '@gugu/core/shared/types/chat'
import type { ExtensionAppDetailLink } from '@gugu/core/shared/ui/guguLink'
import { CloudComputerPane } from '@/components/cloudComputer/CloudComputerPane'
import { wantsCloudComputerArea } from '@/components/cloudComputer/entry'
import { useSelect } from '@/lib/selectStore'
import { MobileAppsSection } from '@/components/settings/MobileAppsSection'
import { SettingsDetailNavigation, type SettingsDetailState } from '@/components/settings/SettingsDetailNavigation'
import { ModalBack } from '@/components/ui/ModalClose'
import { Pane, PaneHeader } from '@/components/ui/Pane'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { Sheet } from '@/components/ui/Sheet'
import { withoutCloudComputer } from '@/lib/cloudComputerDevice'
import { useCloudComputersTab } from '@/lib/billing/myCloudComputer'
import { queryClient } from '@/lib/replica'
import { cloudSnapshotOf, useCloudComputer } from '@/lib/cloudComputer'
import { useDevicesStore } from '@/store/devicesContext'
import { useMarketShelf } from '@/components/appSlot/marketShelf'
import { PhoneMarketShelf } from './PhoneMarketShelf'
import { PhoneMarketAgents, PhoneMarketLocalAgents } from './PhoneMarketAgents'
import { PhoneMarketConnections } from './PhoneMarketConnections'
import { PhoneMarketRemoteApps } from './PhoneMarketRemoteApps'
import { MachinePicker } from '@renderer/features/remote-hosts/machine-picker'
import { machineChoiceFromDevice } from '@renderer/features/remote-hosts/machine-choice'
import { usePanelScroll } from '@/hooks/usePanelScroll'
import { PhoneExpertMarket } from './PhoneExpertMarket'
import { PhoneSkillInstalled, PhoneSkillMarket } from './PhoneSkillMarket'
import { lastSkillComputer } from '@renderer/features/apps/skill-market/skill-market'
import './phone-market.css'

const AREAS = ['agents', 'experts', 'apps', 'connectors', 'skills'] as const
/** 云电脑是账号的、没有「已安装」那一面,只在市场里多一栏。 */
type Area = typeof AREAS[number] | 'computer'
const SHELF_KINDS = { agents: 'agent', experts: 'expert', apps: 'app', connectors: 'connector', skills: 'skill' } as const

interface Props {
  initialArea: Area
  appDetail?: ExtensionAppDetailLink
  onHandledAppDetail?: () => void
  showMarketTabs: boolean
  installedOpen: boolean
  onCreateAgent?: () => void
  onCloseInstalled(): void
}

export function PhoneMarketplace({ initialArea, appDetail, onHandledAppDetail, showMarketTabs, installedOpen, onCloseInstalled, onCreateAgent }: Props) {
  const wanted = useSelect(wantsCloudComputerArea, (value) => value)
  const [choice, setArea] = useState<Area>(wanted ? 'computer' : initialArea)
  useEffect(() => {
    if (!wanted) return
    setArea('computer')
    wantsCloudComputerArea.set(false)
  }, [wanted])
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
  const computersTab = useCloudComputersTab()
  const area = choice === 'computer' && !computersTab ? 'agents' : choice
  const areas: readonly Area[] = computersTab ? [...AREAS, 'computer'] : AREAS
  const shelf = useMarketShelf()
  const [onShelf, setOnShelf] = useState(false)
  return <QueryClientProvider client={queryClient}>
    <div className="phone-market" data-testid="phone-market">
      <MarketAreas areas={areas} area={area} onAreaChange={setArea} showTabs={showMarketTabs}>
        <MarketBody area={area} shelf={shelf} onShelf={onShelf} onShelfChange={setOnShelf} devices={desktopDevices} onCreateAgent={onCreateAgent}
          requestedApp={requestedApp} onHandledAppDetail={onHandledAppDetail} onCloseRequestedApp={() => setRequestedApp(undefined)} />
      </MarketAreas>
    </div>
    {installedOpen && <InstalledMarket initialArea={area === 'computer' ? 'agents' : area} devices={desktopDevices} thisPhone={thisPhone}
      onCreateAgent={onCreateAgent} onClose={onCloseInstalled} />}
  </QueryClientProvider>
}

/** One market tab: the account's shelf when it is the one chosen, else that tab's public market. */
function MarketBody({ area, shelf, onShelf, onShelfChange, devices, onCreateAgent, requestedApp, onHandledAppDetail, onCloseRequestedApp }: {
  area: Area
  shelf: ReturnType<typeof useMarketShelf>
  onShelf: boolean
  onShelfChange(onShelf: boolean): void
  devices: Device[]
  onCreateAgent?: () => void
  requestedApp?: { link: ExtensionAppDetailLink; installed: boolean }
  onHandledAppDetail?: () => void
  onCloseRequestedApp(): void
}) {
  if (area === 'computer') return <>
    {requestedApp && <RequestedApps market={false} devices={devices} requestedApp={requestedApp} onHandled={onHandledAppDetail} onClose={onCloseRequestedApp} />}
    <CloudComputerPane />
  </>
  const shelfShown = !!shelf && onShelf
  const catalogHost = devices.find(device => device.is_online) ?? devices[0] ?? null
  const appsShown = area === 'apps' && !shelfShown
  return <>
    {shelf && <ShelfTabs label={shelf.label} onShelf={onShelf} onChange={onShelfChange} />}
    {shelfShown && <PhoneMarketShelf key={area} shelf={shelf} tab={SHELF_KINDS[area]} devices={devices} catalogHost={catalogHost} onCreateAgent={onCreateAgent} />}
    {!shelfShown && area === 'agents' && <PhoneMarketAgents device={catalogHost} targets={devices} installed={false} />}
    {!shelfShown && area === 'experts' && <PhoneExpertMarket installedOnly={false} onCreateAgent={onCreateAgent} />}
    {(appsShown || requestedApp) && <RequestedApps market={appsShown} devices={devices} requestedApp={requestedApp} onHandled={onHandledAppDetail} onClose={onCloseRequestedApp} />}
    {!shelfShown && area === 'connectors' && <PhoneMarketConnections mode="market" devices={devices} installedDeviceId={null} />}
    {!shelfShown && area === 'skills' && <PhoneSkillMarket devices={devices} />}
  </>
}

function ShelfTabs({ label, onShelf, onChange }: { label: string; onShelf: boolean; onChange(onShelf: boolean): void }) {
  const { t } = useTranslation('main')
  return <div className="px-4 py-2">
    <SegmentedTabs ariaLabel={t('settings.nav.apps')} value={onShelf ? 'shelf' : 'market'} onChange={value => onChange(value === 'shelf')}
      items={[{ value: 'market', label: t('settings.nav.apps') }, { value: 'shelf', label }]} />
  </div>
}

/** The Apps market, or only the detail a link asked for. */
function RequestedApps({ market, devices, requestedApp, onHandled, onClose }: {
  market: boolean
  devices: Device[]
  requestedApp?: { link: ExtensionAppDetailLink; installed: boolean }
  onHandled?: () => void
  onClose(): void
}) {
  return <MobileAppsSection mode={market ? 'market' : 'detail'} devices={devices}
    appDetail={requestedApp?.link} openInstalledDetail={requestedApp?.installed}
    onHandledAppDetail={onHandled} onCloseRequestedDetail={requestedApp ? onClose : undefined} />
}

function MarketAreas({ areas = AREAS, area, onAreaChange, showTabs = true, children }: {
  areas?: readonly Area[]
  area: Area
  onAreaChange(area: Area): void
  showTabs?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation('main')
  const id = useId()
  const items = areas.map(value => ({ value, label: t(`phoneMarket.${value}`), panelId: `${id}-${value}` }))
  return <>
    {showTabs && <div className="phone-market-tabs">
      <SegmentedTabs items={items} value={area} onChange={onAreaChange} ariaLabel={t('settings.nav.apps')} />
    </div>}
    <div id={`${id}-${area}`} role="tabpanel" aria-label={t(`phoneMarket.${area}`)}>{children}</div>
  </>
}

/** 「设备」 above 已安装: this phone (not for skills: the phone keeps none), each computer, and the account for connectors. */
function InstalledDevicePicker({ area, devices, thisPhone, scope, onSelect }: {
  area: Area; devices: readonly Device[]; thisPhone: Device | null; scope: string; onSelect(id: string): void
}) {
  const { t } = useTranslation('main')
  if (!devices.length && !(area === 'connectors' && thisPhone)) return null
  return <div className="phone-market-device">
    {t('phoneMarket.device')}
    <MachinePicker selectedId={scope} onSelect={onSelect} offlineSelectable twoLineRows
      machines={[...(area === 'skills' ? [] : [{ id: 'this-phone', label: t('phoneMarket.thisPhone'), isLocal: true, isOnline: true, kind: 'phone' as const }]), ...devices.map(machineChoiceFromDevice)]}
      account={area === 'connectors' ? { id: 'account', label: t('phoneMarket.accountConnections') } : undefined} />
  </div>
}

function InstalledArea({ area, selected, selectedId, devices, thisPhone }: {
  area: Exclude<Area, 'experts'>; selected: Device | undefined; selectedId: string | null; devices: readonly Device[]; thisPhone: Device | null
}) {
  if (area === 'agents') return selected
    ? <PhoneMarketAgents key={selected.device_id} device={selected} targets={devices} installed />
    : <PhoneMarketLocalAgents device={thisPhone} />
  if (area === 'apps') return selected
    ? <PhoneMarketRemoteApps key={selected.device_id} device={selected} devices={devices} />
    : <MobileAppsSection mode="installed" devices={devices} />
  if (area === 'skills') return selected ? <PhoneSkillInstalled key={selected.device_id} device={selected} devices={devices} /> : null
  return <PhoneMarketConnections key={selectedId} mode="installed" devices={devices} installedDeviceId={selectedId} />
}

function InstalledMarket({ initialArea, devices, thisPhone, onClose, onCreateAgent }: {
  onCreateAgent?: () => void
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
        {!detail && area !== 'experts' && <InstalledDevicePicker area={area} devices={devices} thisPhone={thisPhone} scope={scope} onSelect={setDeviceId} />}
        <SettingsDetailNavigation.Provider value={setDetail}>
          <MarketAreas area={area} onAreaChange={setArea} showTabs={!detail}>
            {area === 'experts'
              ? <PhoneExpertMarket installedOnly onCreateAgent={onCreateAgent && (() => { onClose(); onCreateAgent() })} />
              : <InstalledArea area={area} selected={selected} selectedId={selectedId} devices={devices} thisPhone={thisPhone} />}
          </MarketAreas>
        </SettingsDetailNavigation.Provider>
      </div>
    </Pane>
  </Sheet>
}
