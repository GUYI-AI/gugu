import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useReplica } from '@/lib/replica'
import { agentHomeUpgradeResults } from '@renderer/features/settings/subscriptions/agent-home-upgrade-notice'
import { AgentHomeMigrationResultList } from './AgentHomeMigrationResultList'
import { customModels } from '@renderer/features/sessions/session-config/custom-models'
import type { CustomModelConnection } from '@gugu/session-core/models/custom-model'
import { ModelImportDialog } from '../ModelImportDialog'
import { modelImportSource } from '../model-import-source'
import { DataImportSection } from './DataImportSection'
import { AgentConfigImport, TerminalConfigurationGroup } from './AgentConfigImport'
import { agentConfigImportHomes } from '@renderer/features/settings/subscriptions/ensure-agent-home'
import { useExternalImportProviders } from './use-external-import-providers'

export function DesktopDataImportSection({ onClose }: { onClose: () => void }) {
  const { providers, historyDialog } = useExternalImportProviders()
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
      <DataImportSection modelImports={modelImports} onClose={onClose} extraProviders={providers} localDetails={<><TerminalConfigImports machine={null} /><AgentHomeMigrationResults /></>} machineDetails={(machine) => <TerminalConfigImports key={machine} machine={machine} />} />
      {historyDialog}
      {importing?.length ? <ModelImportDialog connections={importing} onClose={() => setImporting(null)} /> : null}
    </>
  )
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

function TerminalConfigImports({ machine }: { machine: string | null }) {
  const { t } = useTranslation('main')
  const reading = useReplica(agentConfigImportHomes, [machine])
  if (reading.state === 'error') return <p role="status" className="gg-import-meta">{t('agentHome.migrationReadFailed')}</p>
  if (reading.state !== 'value') return null
  return <TerminalConfigurationGroup>{reading.value.map(({ providerId }) =>
    <AgentConfigImport key={`${machine ?? 'local'}:${providerId}`} providerId={providerId} machine={machine} grouped />)}</TerminalConfigurationGroup>
}
