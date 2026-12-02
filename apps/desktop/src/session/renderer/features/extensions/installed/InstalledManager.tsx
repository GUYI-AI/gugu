import { useRef } from 'react'
import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import { MachineList } from '@/components/ui/MachineList'
import { useInstalledMachines } from './use-installed-machines'
import { LOCAL_IMPORT_DEVICE } from '@renderer/features/session-import/import-source'
import { LibraryHostProvider, machineLibraryHost } from '@renderer/features/library/library-host'
import { orderMachines, type MachineChoice } from '@renderer/features/remote-hosts/machine-choice'
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store'
import { ExtensionsSettingsCard } from '@renderer/features/settings/components/ExtensionsSettingsCard'
import { InstalledAgents } from './InstalledAgents'
import { InstalledConnectors } from './InstalledConnectors'
import { ProjectNav, ProjectReadOnly } from './InstalledProjects'
import { InstalledSkills } from './InstalledSkills'
import { InstalledItems, pageScroller, type InstalledGroupHead, type InventoryView } from './InstalledItems'
import type { InstalledItem, InstalledSection } from './installed-item'
import type { AppsLocation } from '@renderer/features/apps/apps-location'
import './installed-manager.css'

type InstalledPlace = NonNullable<AppsLocation['installed']>

/** The Installed page, at `place` (the Apps location's `installed`), listing `section` (the tab): every change of device or layout moves it. */
export const InstalledManager = observer(function InstalledManager({
  place, section, onPlace, onOpenAgent, onOpenApp,
}: {
  place: InstalledPlace
  section: InstalledSection
  onPlace: (next: InstalledPlace) => void
  onOpenAgent: (id: string, deviceId?: string) => void
  onOpenApp: (id: string, deviceId?: string) => void
}) {
  const { t } = useTranslation('main')
  const itemsRef = useRef<HTMLDivElement>(null)
  const layout = place.layout ?? (section === 'apps' || section === 'skills' ? 'list' : 'grid')
  const selected = place.deviceId ?? LOCAL_IMPORT_DEVICE
  const setLayout = (next: InventoryView) => onPlace({ ...place, layout: next })
  const setSelected = (id: string) => onPlace({ ...place, deviceId: id === LOCAL_IMPORT_DEVICE ? undefined : id, projectId: undefined, scroll: undefined, focusId: undefined, query: undefined })
  // #1800 Connectors and skills have a project level too: each agent reads it itself, so it is listed, read only.
  const projectsShown = section === 'connectors' || section === 'skills'
  const projectId = projectsShown ? place.projectId : undefined
  const setProject = (id: string) => onPlace({ ...place, projectId: id, scroll: undefined, focusId: undefined, query: undefined })
  const choices = orderMachines(useInstalledMachines())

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
  const renderItems = (items: readonly InstalledItem[], state?: { loading?: boolean; error?: boolean; groupHeads?: ReadonlyMap<string, InstalledGroupHead> }) => (
    <InstalledItems key={`${machine.id}:${section}`} items={items} {...state} offline={host.remote?.online === false}
      section={section} layout={layout} setLayout={setLayout}
      remoteLabel={deviceId ? machine.label : undefined} itemsRef={itemsRef} scroll={place.scroll} focusId={place.focusId}
      query={place.query ?? ''} setQuery={(query) => onPlace({ ...place, query, focusId: undefined })}
      searchLabel={section === 'skills' ? t('installedManager.searchSkills') : undefined} />
  )
  // Opening one is a step away from this page: it keeps how far down the list was, for coming back.
  const leave = (focusId: string) => onPlace({ ...place, focusId, scroll: pageScroller(itemsRef.current)?.scrollTop ?? 0 })
  const openApp = (id: string) => { leave(id); onOpenApp(id, deviceId) }
  const openAgent = (id: string) => { leave(id); onOpenAgent(id, deviceId) }

  return (
    <div className="gg-installed-body" data-testid="installed-manager">
      <LibraryHostProvider value={host} key={host.key}>
        <div className="gg-installed-side">
          <MachineList label={t('settings.nav.devices')} machines={visibleChoices} selected={projectId ? '' : machine.id}
            onlineLabel={t('installedManager.online')} offlineLabel={t('installedManager.offlineStatus')} onSelect={setSelected} />
          {projectsShown && <ProjectNav selected={projectId ?? null} onSelect={setProject} />}
        </div>
        {host.remote?.online === false ? renderItems([]) : projectId ? (
          <ProjectReadOnly section={section as 'connectors' | 'skills'} projectId={projectId}
            deviceLabel={deviceId ? machine.label : t('installedManager.thisComputer')} layout={layout} setLayout={setLayout} />
        ) : section === 'skills' ? (
          <InstalledSkills render={renderItems} onOpenApp={openApp} />
        ) : section === 'agents' ? (
          <InstalledAgents render={renderItems} onOpenAgent={openAgent} />
        ) : section === 'apps' ? (
          <ExtensionsSettingsCard renderInstalledApps={renderItems} onOpenInstalledApp={openApp} />
        ) : (
          <InstalledConnectors render={renderItems} directManagement={place.direct === true} />
        )}
      </LibraryHostProvider>
    </div>
  )
})
