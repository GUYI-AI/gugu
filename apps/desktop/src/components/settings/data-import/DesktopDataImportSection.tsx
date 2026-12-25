import { CN_BUILD } from '@gugu/core/shared/region';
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
import { terminalAppProvider } from './terminal-configuration-provider'
import { LOCAL_DEVICE_SCOPE, settingsDeviceStore } from '@renderer/features/remote-hosts/device-scope-store'
import { machineRoster } from '@renderer/features/remote-hosts/device-scope-picker'

export const DesktopDataImportSection = observer(function DesktopDataImportSection() {
  const { providers: external, historyDialog } = useExternalImportProviders()
  // The machine in use, as the rest of the page reads it. null = not known yet (the machine list is not read): only this
  // computer's homes are read, and DataImportSection draws nothing below the picker until it is known.
  const machine = settingsDeviceStore.effective(machineRoster)
  const terminals = useTerminalApps(machine === LOCAL_DEVICE_SCOPE ? null : machine)
  const providers = useMemo(() => [...terminals, ...external], [terminals, external])
  const models = useReplica(customModels, [null])
  const [importing, setImporting] = useState<readonly CustomModelConnection[] | null>(null)
  // China build: no model configuration is taken over from other tools.
  const modelImports = !CN_BUILD && models.state === 'value' ? {
    refresh: () => { void customModels.refresh(null) },
    count: (source: string) => models.value.filter(model => model.pendingImport && modelImportSource(model) === (source === 'claude-code' ? 'claude' : source)).length,
    hasSaved: (source: string) => models.value.some(model => !model.pendingImport && modelImportSource(model) === (source === 'claude-code' ? 'claude' : source)),
    open: (source: string) => setImporting(models.value.filter(model => model.pendingImport && modelImportSource(model) === (source === 'claude-code' ? 'claude' : source))),
  } : undefined
  return (
    <>
      <DataImportSection modelImports={modelImports} extraProviders={providers} />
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
  const covered = new Set(importProviders.flatMap(({ agentHome }) => agentHome ? [agentHome] : []))
  const names = new Map<string, string>()
  for (const reading of homes) if (reading.state === 'value') for (const home of reading.value) {
    if (!covered.has(home.providerId) && !names.has(home.providerId)) names.set(home.providerId, home.name)
  }
  const key = JSON.stringify([...names].sort())
  return useMemo(() => (JSON.parse(key) as [string, string][]).map(([cli, name]) => terminalAppProvider(cli, name)), [key])
}
