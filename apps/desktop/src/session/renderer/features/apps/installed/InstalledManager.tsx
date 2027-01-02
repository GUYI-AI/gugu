import { devicesModel } from '@/store/devicesCache'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { machineUnavailableReason } from '@renderer/features/remote-hosts/connection-status'
import { useRef, useState } from 'react'
import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import { Monitor } from '@/lib/icons'
import { MarketRailList, MarketRailRow, MarketShellSlot } from '@renderer/features/apps/panel/market-rail'
import { useInstalledMachines } from './use-installed-machines'
import { LOCAL_IMPORT_DEVICE } from '@renderer/features/session-import/import-source'
import { LibraryHostProvider, machineLibraryHost } from '@renderer/features/library/library-host'
import { orderMachines, type MachineChoice } from '@renderer/features/remote-hosts/machine-choice'
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store'
import { AppsSettingsCard } from '@renderer/features/settings/components/AppsSettingsCard'
import { InstalledBots } from '@/components/bots/MarketBots'
import { InstalledAgents } from './InstalledAgents'
import { InstalledConnectors } from './InstalledConnectors'
import { FolderInstallations } from './FolderInstallations'
import { AddSkillButton, InstalledSkills } from './InstalledSkills'
import { InstalledItems, type InstalledItemsState } from './InstalledItems'
import type { InstalledItem, InstalledSection } from './installed-item'
import type { AppsLocation } from '@renderer/features/apps/apps-location'
import { scrollingAncestor } from '@gugu/session-ui/react/growing-list'
import './installed-manager.css'

type InstalledPlace = NonNullable<AppsLocation['installed']>

/** The Installed page, at `place` (the Apps location's `installed`), listing `section` (the tab): every change of device moves it. */
export const InstalledManager = observer(function InstalledManager({
  place, section, onPlace, onOpenAgent, onOpenApp,
}: {
  place: InstalledPlace
  section: InstalledSection
  onPlace: (next: InstalledPlace) => void
  onOpenAgent: (id: string, deviceId?: string) => void
  onOpenApp: (id: string, deviceId?: string) => void
}) {
  const { translate } = useSessionMessages()
  const { t, i18n } = useTranslation('main')
  const itemsRef = useRef<HTMLDivElement>(null)
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set())
  const selected = place.deviceId ?? LOCAL_IMPORT_DEVICE
  const setSelected = (id: string) => onPlace({ ...place, deviceId: id === LOCAL_IMPORT_DEVICE ? undefined : id, scroll: undefined, focusId: undefined, query: undefined })
  const choices = orderMachines(useInstalledMachines(), i18n.language)

  const selectedChoice = choices.find(({ id }) => id === selected)
  const machine: MachineChoice = selectedChoice ?? (selected === LOCAL_IMPORT_DEVICE ? choices[0]! : {
    id: selected, label: selected, isLocal: false, isOnline: false,
  })
  const deviceId = machine.isLocal ? undefined : machine.id
  const device = deviceId ? remoteHostsStore.device(deviceId) : null
  const host = machineLibraryHost(deviceId ? {
    deviceId,
    deviceLabel: machine.label,
    online: machine.isOnline && !machine.cloudComputer,
    lastSeenAt: device?.lastSeenAt ?? null,
    hostKind: device?.hostKind,
  } : null)
  const visibleChoices = selectedChoice ? choices : [...choices, machine]
  const renderItems = (items: readonly InstalledItem[], state?: InstalledItemsState) => (
    <>
      {section === 'skills' && <MarketShellSlot slot="add"><AddSkillButton /></MarketShellSlot>}
      <InstalledItems key={`${machine.id}:${section}`} items={items} {...state} offline={host.remote?.online === false}
        offlineReason={deviceId ? machineUnavailableReason(remoteHostsStore.connectionState(deviceId), machine.label,
          translate, undefined, device?.signInExpiredAt) : undefined}
        onRetry={deviceId ? async () => {
          await devicesModel.refresh()
          const reading = devicesModel.peek()
          return reading.state === 'value' && !reading.error && reading.value.some(row => row.device_id === deviceId && row.is_online)
        } : undefined}
        section={section}
        remoteLabel={deviceId ? machine.label : undefined} itemsRef={itemsRef} scroll={place.scroll} focusId={place.focusId}
        query={place.query ?? ''} setQuery={(query) => onPlace({ ...place, query, focusId: undefined })}
        unfolded={unfolded} setUnfolded={setUnfolded}
        searchLabel={section === 'skills' ? t('installedManager.searchSkills') : undefined} />
    </>
  )
  // Opening one is a step away from this page: it keeps how far down the list was, for coming back.
  const leave = (focusId: string) => onPlace({ ...place, focusId, scroll: scrollingAncestor(itemsRef.current)?.scrollTop ?? 0 })
  const openApp = (id: string) => { leave(id); onOpenApp(id, deviceId) }
  const openAgent = (id: string) => { leave(id); onOpenAgent(id, deviceId) }

  return (
    <div className="gg-installed-body" data-testid="installed-manager">
      <LibraryHostProvider value={host} key={host.key}>
        {/* Which device's items: the shell's rail, where a market puts its categories. */}
        <MarketShellSlot slot="rail">
          <MarketRailList label={t('settings.nav.devices')} title={t('settings.nav.devices')} testId="installed-devices">
            {visibleChoices.map((choice) => (
              <MarketRailRow key={choice.id} selected={choice.id === machine.id} onSelect={() => setSelected(choice.id)}
                icon={Monitor} title={choice.label} label={choice.label} testId={`installed-device-${choice.id}`}
                trailing={choice.isLocal ? undefined : (
                  <span className="mk-rail-dot" data-online={choice.isOnline || undefined} role="img"
                    aria-label={choice.isOnline ? t('installedManager.online') : remoteHostsStore.connectionState(choice.id) === 'offline'
                      ? t('installedManager.offlineStatus') : machineUnavailableReason(remoteHostsStore.connectionState(choice.id), choice.label, translate)} />
                )}>
                {choice.label}
              </MarketRailRow>
            ))}
          </MarketRailList>
        </MarketShellSlot>
        {host.remote?.online === false ? (
          // The person's own texts are the account's: they stay while the device they are looked at from is away.
          section === 'skills' ? <InstalledSkills render={renderItems} onOpenApp={openApp} /> : renderItems([])
        ) : section === 'skills' || section === 'connectors' ? (
          <FolderInstallations key={section} section={section} render={renderItems}>
            {withFolders => section === 'skills'
              ? <InstalledSkills render={withFolders} onOpenApp={openApp} />
              : <InstalledConnectors render={withFolders} directManagement={place.direct === true} />}
          </FolderInstallations>
        ) : section === 'agents' ? (
          <InstalledAgents render={renderItems} onOpenAgent={openAgent} />
        ) : (
          <AppsSettingsCard renderInstalledApps={renderItems} onOpenInstalledApp={openApp} />
        )}
        {section === 'agents' && <InstalledBots query={place.query ?? ''} />}
      </LibraryHostProvider>
    </div>
  )
})
