import { useMemo, useState } from 'react'
import { observer } from 'mobx-react-lite'
import { useReplica, useReplicas } from '@/lib/replica'
import { customModels } from '@renderer/features/sessions/session-config/custom-models'
import type { CustomModelConnection } from '@gugu/session-core/models/custom-model'
import { ModelImportDialog } from '../ModelImportDialog'
import { modelImportSource } from '../model-import-source'
import { DataImportSection } from './DataImportSection'
import { agentConfigImportHomes } from '@renderer/features/settings/subscriptions/ensure-agent-home'
import { useExternalImportProviders } from './use-external-import-providers'
import { importProviders } from './import-providers'
import { additionalTerminalApps, terminalAppProvider } from './terminal-configuration-provider'
import { LOCAL_DEVICE_SCOPE, settingsDeviceStore } from '@renderer/features/remote-hosts/device-scope-store'
import { machineRoster } from '@renderer/features/remote-hosts/device-scope-picker'

export const DesktopDataImportSection = observer(function DesktopDataImportSection() {
  const { providers: external, historyDialog } = useExternalImportProviders()
  // The machine in use, as the rest of the page reads it. null = not known yet (the machine list is not read): only this
  // computer's homes are read, and DataImportSection draws nothing below the picker until it is known.
  const machine = settingsDeviceStore.effective(machineRoster)
  const { terminals, inventory } = useTerminalApps(machine === LOCAL_DEVICE_SCOPE ? null : machine)
  const providers = useMemo(() => [...terminals, ...external], [terminals, external])
  const models = useReplica(customModels, [null])
  const [importing, setImporting] = useState<readonly CustomModelConnection[] | null>(null)
  const modelImports = models.state === 'value' ? {
    refresh: () => { void customModels.refresh(null) },
    count: (source: string) => models.value.filter(model => model.pendingImport && modelImportSource(model) === (source === 'claude-code' ? 'claude' : source)).length,
    hasSaved: (source: string) => models.value.some(model => !model.pendingImport && modelImportSource(model) === (source === 'claude-code' ? 'claude' : source)),
    open: (source: string) => setImporting(models.value.filter(model => model.pendingImport && modelImportSource(model) === (source === 'claude-code' ? 'claude' : source))),
  } : undefined
  return (
    <>
      <DataImportSection modelImports={modelImports} extraProviders={providers} terminalInventory={inventory} />
      {historyDialog}
      {importing?.length ? <ModelImportDialog connections={importing} onClose={() => setImporting(null)} /> : null}
    </>
  )
})

/**
 * The CLIs with a terminal configuration to import but no app row of their own (Kimi, Qwen), on this computer or the
 * picked machine: each becomes an app row whose one category is that configuration.
 */
function useTerminalApps(machine: string | null) {
  const homes = useReplicas(agentConfigImportHomes, machine ? [[null], [machine]] : [[null]])
  // Keep the rows of a machine that answered while the other is loading or unavailable.
  const available = homes.filter(reading => reading.state === 'value').flatMap(reading => reading.value)
  const failed = homes.some(reading => reading.state === 'error' || (reading.state === 'value' && reading.error))
  const pending = homes.some(reading => reading.state === 'unknown')
  const key = JSON.stringify(additionalTerminalApps(available, importProviders))
  const terminals = useMemo(() => (JSON.parse(key) as [string, string][]).map(([cli, name]) => terminalAppProvider(cli, name)), [key])
  return { terminals, inventory: { failed, pending, refresh: () => agentConfigImportHomes.refresh() } }
}
