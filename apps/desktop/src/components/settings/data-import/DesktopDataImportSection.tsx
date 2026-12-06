import { useEffect, useMemo, useState } from 'react'
import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import { useReplica, useReplicas } from '@/lib/replica'
import { agentHomeUpgradeResults } from '@renderer/features/settings/subscriptions/agent-home-upgrade-notice'
import { AgentHomeMigrationResultList } from './AgentHomeMigrationResultList'
import { customModels } from '@renderer/features/sessions/session-config/custom-models'
import type { CustomModelConnection } from '@gugu/session-core/models/custom-model'
import { ModelImportDialog } from '../ModelImportDialog'
import { modelImportSource } from '../model-import-source'
import { DataImportSection } from './DataImportSection'
import { agentConfigImportHomes } from '@renderer/features/settings/subscriptions/ensure-agent-home'
import { useExternalImportProviders } from './use-external-import-providers'
import { importProviders } from './import-providers'
import { terminalAppProvider } from './terminal-configuration-provider'
import { settingsDeviceStore } from '@renderer/features/remote-hosts/device-scope-store'

export const DesktopDataImportSection = observer(function DesktopDataImportSection({ onClose }: { onClose: () => void }) {
  const { providers: external, historyDialog } = useExternalImportProviders()
  const terminals = useTerminalApps(settingsDeviceStore.selected === 'local' ? null : settingsDeviceStore.selected)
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
      <DataImportSection modelImports={modelImports} onClose={onClose} extraProviders={providers} localDetails={<AgentHomeMigrationResults />} />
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

function AgentHomeMigrationResults() {
  const { t } = useTranslation('main')
  const reading = useReplica(agentHomeUpgradeResults, [])
  const preparing = reading.state === 'value' && reading.value.some((home) => home.migrationPreparation)
  useEffect(() => {
    if (!preparing) return
    const timer = setInterval(() => {
      // The replica publishes read errors to the existing error UI.
      void agentHomeUpgradeResults.refresh().catch(() => {})
    }, 1000)
    return () => clearInterval(timer)
  }, [preparing])
  if (reading.state === 'error') return <p role="status" className="gg-import-meta">{t('agentHome.migrationReadFailed')}</p>
  if (reading.state !== 'value') return null
  return <AgentHomeMigrationResultList homes={reading.value} />
}
