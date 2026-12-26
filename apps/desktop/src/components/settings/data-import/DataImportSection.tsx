import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key'
import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react'
import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from '@/lib/icons'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/Button'
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store'
import { LOCAL_DEVICE_SCOPE, settingsDeviceStore } from '@renderer/features/remote-hosts/device-scope-store'
import { DeviceScopePicker, DeviceScopeStatus, machineRoster } from '@renderer/features/remote-hosts/device-scope-picker'
import { importDeviceChoices } from '@renderer/features/session-import/import-device'
import { agentHomeUpgradeResults } from '@renderer/features/settings/subscriptions/agent-home-upgrade-notice'
import { currentCategoryResults } from './environment-import-view'
import { LocalImportSources, RemoteImportSources, type ModelImports } from './ImportSourceRows'
import { importedSourceHistory, importSourceCounts } from './import-replicas'
import { importJobs } from './import-queue'
import { importProviders, registerExtraImportProviders, type ImportProvider } from './import-providers'
import { ImportSyncSettings } from './ImportSyncSettings'
import { SettingsPage } from '../SettingsPrimitives'
import './data-import.css'

const NO_EXTRA_PROVIDERS: readonly ImportProvider[] = []

type TerminalInventory = { failed: boolean; pending: boolean; refresh(): Promise<void> }

function InventoryStatus({ inventory }: { inventory?: TerminalInventory }) {
  const { t } = useTranslation('main')
  if (inventory?.failed) return <span className="gg-import-meta" role="alert">{t('settings.dataImport.readFailed')}</span>
  if (inventory?.pending) return <span className="gg-import-meta" role="status">{t('settings.dataImport.reading')}</span>
  return null
}

export const DataImportSection = observer(function DataImportSection({
  extraProviders = NO_EXTRA_PROVIDERS, modelImports, terminalInventory,
}: { extraProviders?: readonly ImportProvider[]; modelImports?: ModelImports; terminalInventory?: TerminalInventory }) {
  const { t } = useTranslation('main')
  const { user } = useAuth()
  const importSettings = useAppSettingsKey('dataImport').settings
  // The machine is the settings' one picker (DeviceScopePicker), as on the model and machine pages.
  // null: another machine is chosen and the machine list is not read yet — nothing below is shown or started.
  const selectedMachine = settingsDeviceStore.effective(machineRoster)
  const jobs = useSyncExternalStore(importJobs.subscribe, importJobs.getSnapshot)
  const ownerJobs = jobs.filter(({ ownerId }) => ownerId === user?.id)
  const local = selectedMachine === LOCAL_DEVICE_SCOPE
  // Each row's own result: kept in the settings for this computer; another machine's are this run's only.
  const stored = user && importSettings.state === 'value' ? importSettings.value.value.owners[user.id]?.categoryResults : undefined
  const results = local ? stored ?? [] : currentCategoryResults(ownerJobs.flatMap(({ provider, devices, finishedAt, result }) =>
    finishedAt && result && devices.some(({ deviceId }) => deviceId === selectedMachine)
      ? [{ providerId: provider.id, finishedAt, items: result.details, sessions: result.imported.length }] : []))
  useEffect(() => { remoteHostsStore.start() }, [])
  // Registered before the rows below read them: a read of an unregistered source would keep its null.
  useLayoutEffect(() => registerExtraImportProviders(extraProviders), [extraProviders])
  const machines = importDeviceChoices(t('settings.dataImport.thisComputer'),
    [...remoteHostsStore.hosts.values()].map(({ device }) => device)).filter((machine) => !machine.isLocal)
  const providers = [...importProviders, ...extraProviders]

  return (
    <SettingsPage className="gg-data-import">
      <div className="gg-import-toolbar">
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <DeviceScopePicker store={settingsDeviceStore} />
          <DeviceScopeStatus store={settingsDeviceStore} />
        </span>
        <Button variant="ghost" size="sm" onClick={() => {
          void terminalInventory?.refresh()
          void importSourceCounts.refresh(); void importedSourceHistory.refresh(); void agentHomeUpgradeResults.refresh(); modelImports?.refresh?.()
        }}><RefreshCw size={14} />{t('settings.dataImport.refresh')}</Button>
      </div>
      <div className="gg-settings-page">
        {user && selectedMachine !== null && <>
          <InventoryStatus inventory={terminalInventory} />
          {local ? (
            <>
              <LocalImportSources modelImports={modelImports} providers={providers} ownerId={user.id} jobs={ownerJobs} results={results} />
              <ImportSyncSettings ownerId={user.id} />
            </>
          ) : (
            <RemoteImportSources machine={machines.find(({ id }) => id === selectedMachine)} providers={providers.filter((provider) => !provider.localOnly)} ownerId={user.id} jobs={ownerJobs} results={results} />
          )}
        </>}
      </div>
    </SettingsPage>
  )
})
