import { useAppSettingsKey } from '@renderer/features/settings/use-app-settings-key'
import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react'
import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from '@/lib/icons'
import { retryOf, type Reading } from '@/lib/replica'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/Button'
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store'
import { LOCAL_DEVICE_SCOPE, settingsDeviceStore } from '@renderer/features/remote-hosts/device-scope-store'
import { DeviceScopePicker, DeviceScopeStatus, machineRoster } from '@renderer/features/remote-hosts/device-scope-picker'
import { importDeviceChoices } from '@renderer/features/session-import/import-device'
import { agentHomeUpgradeResults } from '@renderer/features/settings/subscriptions/agent-home-upgrade-notice'
import { currentCategoryResults, type CategoryGroup } from './environment-import-view'
import { LocalImportSources, RemoteImportSources, type ModelImports } from './ImportSourceRows'
import { importedSourceHistory, importSourceCounts } from './import-replicas'
import { importJobs } from './import-queue'
import { importProviders, registerExtraImportProviders, type ImportProvider } from './import-providers'
import { ImportSyncSettings } from './ImportSyncSettings'
import { SettingsPage } from '../SettingsPrimitives'
import './data-import.css'

const NO_EXTRA_PROVIDERS: readonly ImportProvider[] = []

export const DataImportSection = observer(function DataImportSection({
  extraProviders = NO_EXTRA_PROVIDERS, modelImports,
}: { extraProviders?: readonly ImportProvider[]; modelImports?: ModelImports }) {
  const { t } = useTranslation('main')
  const { user } = useAuth()
  const { settings: importSettings, refresh } = useAppSettingsKey('dataImport')
  // The machine is the settings' one picker (DeviceScopePicker), as on the model and machine pages.
  // null: another machine is chosen and the machine list is not read yet — nothing below is shown or started.
  const selectedMachine = settingsDeviceStore.effective(machineRoster)
  const jobs = useSyncExternalStore(importJobs.subscribe, importJobs.getSnapshot)
  const ownerJobs = jobs.filter(({ ownerId }) => ownerId === user?.id)
  const local = selectedMachine === LOCAL_DEVICE_SCOPE
  // Each row's own result: kept in the settings for this computer; another machine's are this run's only.
  const results: Reading<readonly CategoryGroup[]> = local
    ? importSettings.state !== 'value' ? importSettings : {
        ...importSettings, value: (user && importSettings.value.value.owners[user.id]?.categoryResults) ?? [],
      }
    : { state: 'value', stale: false, error: null, value: currentCategoryResults(ownerJobs.flatMap(({ provider, devices, finishedAt, result }) =>
        finishedAt && result && devices.some(({ deviceId }) => deviceId === selectedMachine)
          ? [{ providerId: provider.id, finishedAt, items: result.details, sessions: result.imported.length }] : [])) }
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
          void importSourceCounts.refresh(); void importedSourceHistory.refresh(); void agentHomeUpgradeResults.refresh()
          if (local) {
            void refresh()
            if (modelImports) void retryOf(modelImports)?.()
          }
        }}><RefreshCw size={14} />{t('settings.dataImport.refresh')}</Button>
      </div>
      <div className="gg-settings-page">
        {user && selectedMachine !== null && (local ? (
          <>
            <LocalImportSources modelImports={modelImports} providers={providers} ownerId={user.id} jobs={ownerJobs} results={results} />
            <ImportSyncSettings ownerId={user.id} />
          </>
        ) : (
          <RemoteImportSources machine={machines.find(({ id }) => id === selectedMachine)} providers={providers.filter((provider) => !provider.localOnly)} ownerId={user.id} jobs={ownerJobs} results={results} />
        ))}
      </div>
    </SettingsPage>
  )
})
