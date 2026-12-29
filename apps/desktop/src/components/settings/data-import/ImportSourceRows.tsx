import { MachineConnectionEmpty } from '@/components/connection/MachineConnectionNotice'
import { devicesModel } from '@/store/devicesCache'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { importJobs } from './import-queue'
import { AgentHomePreparationStatus } from './AgentHomePreparationStatus'
import { categoryLabelKey, groupCategories, groupImportProviders, outcomeLabelKey, type CategoryGroup } from './environment-import-view'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Clock } from '@/lib/icons'
import { notify } from '@/lib/notices'
import { useReplica, useReplicas, refreshFailure, retryOf, valueOf, type Reading } from '@/lib/replica'
import { importedSourceHistory, importSourceCounts } from './import-replicas'
import { agentHomeUpgradeResults } from '@renderer/features/settings/subscriptions/agent-home-upgrade-notice'
import { useAgentAuthStatus } from '@renderer/lib/stores/use-agent-auth-status'
import { openShellSettings } from '@renderer/lib/open-shell-settings'
import type { AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { SettingsGroup, SettingsRow, type SettingsRowProps } from '../SettingsPrimitives'
import { Collapse } from '@/components/ui/Collapse'
import { AppIcon } from '@renderer/lib/components/app-icon'
import { machineUnavailableReason } from '@renderer/features/remote-hosts/connection-status'
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store'
import type { MachineChoice } from '@renderer/features/remote-hosts/machine-choice'
import { importsAgents, type ImportedSession, type ImportProvider } from './import-providers'
import { LOCAL_SESSION_ENGINE_PROVIDER } from '@shared/core/session-import/session-import'
import type { BirthGroup } from '@shared/core/sessions/create-session'
import { ImportGroupPrompt } from './ImportGroupPrompt'
import { cancelImport, enqueueImport, isActiveImport, type ImportJob } from './import-queue'
import { importFailureDescription } from './import-failure-copy'
import { TerminalConfigurationDetail, TerminalConfigurationReview } from './AgentConfigImport'
import { copyTextWithFeedback } from '@/lib/copyTextWithFeedback'
import { useCopyConfirmation } from '@/hooks/useCopyConfirmation'

type SourceReading = ReturnType<typeof useReplicas<[string, string | null], Awaited<ReturnType<ImportProvider['scan']>>>>[number]

function useSources(providers: readonly ImportProvider[], deviceId: string | null) {
  const readings = useReplicas(importSourceCounts, providers.map(({ id }) => [id, deviceId]))
  const indexing = readings.some((reading) => reading.state === 'value' && reading.value?.pending)
  useEffect(() => {
    if (!indexing) return
    const timer = setInterval(() => { void importSourceCounts.refresh(undefined, deviceId) }, 1200)
    return () => clearInterval(timer)
  }, [indexing, deviceId])
  return providers.map((provider, index) => {
    const reading = readings[index]
    // A failed refresh keeps the last count beside its error. That count is no longer true: show the error.
    return { provider, reading: reading?.state === 'value' && reading.error
      ? { state: 'error' as const, error: reading.error, retry: reading.retry } : reading }
  })
}

function ImportSourceIcon({ provider }: { provider: ImportProvider }) {
  return (
    <span aria-hidden="true" className="gg-import-icon">
      <AppIcon id={provider.iconId} size={18} />
    </span>
  )
}

/** The active imports of one category, or of a whole app: one runs at a time, and Cancel stops them all. */
function ImportProgress({ jobs, label }: { jobs: readonly ImportJob[]; label: string }) {
  const { t } = useTranslation('main')
  const job = jobs.find(({ state }) => state !== 'queued') ?? jobs[0]!
  const { state } = job
  const canCancel = state !== 'cancelling'
  const stateLabel = state === 'running' && job.preparation?.phase === 'history'
    ? <AgentHomePreparationStatus preparation={{ phase: 'history', startedAt: job.preparation.startedAt, attempt: 1 }} />
    : state === 'running' && job.total > 0 ? `${job.done}/${job.total}`
    : state === 'running' ? t('settings.dataImport.reading')
    : state === 'queued' ? t('settings.dataImport.queued')
    : t('settings.dataImport.cancelling')
  return (
    <div className={canCancel ? 'gg-import-action' : undefined}>
      <span className="gg-import-progress" role="status">
        {stateLabel}
        {state === 'queued' ? <Clock size={16} /> : <LoadingIndicator size="inline" />}
      </span>
      {canCancel && (
        <Button className="gg-import-cancel" variant="secondary" size="sm" onClick={() => jobs.forEach(({ id }) => cancelImport(id))} aria-label={t('settings.dataImport.cancelSource', { source: label })}>
          {t('settings.dataImport.cancel')}
        </Button>
      )}
    </div>
  )
}

function findJob(jobs: readonly ImportJob[], providerId: string, deviceId: string | null) {
  return jobs.find((job) => job.provider.id === providerId && job.devices.some((device) => device.deviceId === deviceId))
}

function sourceCount(reading?: SourceReading): number | undefined {
  const count = reading?.state === 'value' && reading.value && !reading.value.pending ? reading.value.count : undefined
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : undefined
}

function groupDescription(t: ReturnType<typeof useTranslation<'main'>>['t'], translate: ReturnType<typeof useSessionMessages>['translate'], group: {
  verifying?: number
  settled: boolean; failed: boolean; warning?: unknown; total?: number; historyOnly?: boolean; sessions?: number; items: number; refused: number
}) {
  if (group.verifying) return <span role="status">{translate('sessionImport.verifyingCodex', { count: group.verifying })}</span>
  if (group.failed || group.warning) return importFailureDescription(group.warning) ?? t('settings.dataImport.sourceIncomplete')
  if (!group.settled) return t('settings.dataImport.reading')
  if (group.total === undefined) return t('settings.dataImport.categoryUnavailable')
  const parts = [
    group.total > 0 && t(group.historyOnly ? 'settings.dataImport.readOnlyHistory' : 'settings.dataImport.environmentAvailable', { count: group.total }),
    group.sessions ? t('settings.dataImport.importedSessions', { count: group.sessions })
      : group.items > 0 && t('settings.dataImport.result', { count: group.items }),
    group.refused > 0 && t('settings.dataImport.notImported', { count: group.refused }),
  ].filter(Boolean)
  return parts.join(t('settings.dataImport.separator')) || t('settings.dataImport.nothingToImport')
}

// The import button needs the available sources. The summary also needs the results of previous imports.
function groupReading(rows: readonly (SourceReading | undefined)[], modelCount: number | undefined, inputs: readonly (Reading<unknown> | undefined)[]) {
  const failed = inputs.some(reading => reading && refreshFailure(reading)) || rows.some(reading => reading?.state === 'error')
  const ready = modelCount !== undefined && rows.every(reading => sourceCount(reading) !== undefined || (reading?.state === 'value' && reading.value === null))
  return {
    verifying: rows.map(reading => reading?.state === 'value' ? reading.value?.verifying : undefined).find(Boolean),
    ready, total: ready ? modelCount + rows.reduce((sum, reading) => sum + (sourceCount(reading) ?? 0), 0) : undefined,
    failed,
    absent: !failed && modelCount === 0 && rows.every(reading => reading?.state === 'value' && reading.value === null),
    // A source that could not be read says why (no permission, a refused file), not only that it is incomplete.
    warning: rows.map(reading => reading?.state === 'error' ? reading.error
      : reading?.state === 'value' ? reading.value?.warning : undefined).find(Boolean),
    settled: inputs.every(reading => reading?.state !== 'unknown')
      && rows.every(reading => reading?.state === 'value' && !reading.value?.pending),
  }
}

/** Only count finished readings. A source without an upgrade has no extra sessions. */
function importedSessionCount(saved: readonly CategoryGroup[], upgradedSessions = 0) {
  return saved.reduce((sum, result) => sum + (result.sessions ?? 0), upgradedSessions)
}

function groupResult(providers: readonly ImportProvider[], results: RowsProps['results'], kept?: Reading<readonly ImportedSession[]>, upgraded?: Reading<readonly AgentHomeScan[]>) {
  const history = kept?.state === 'value' ? kept.value : null
  const upgrades = providers.some(provider => provider.agentHome) ? upgraded : undefined
  const home = upgrades?.state === 'value' ? upgrades.value.find(({ providerId }) => providers.some(provider => provider.agentHome === providerId)) : undefined
  const saved = valueOf(results)?.filter(({ providerId }) => providers.some(provider => provider.id === providerId))
  const inputs = [results, kept, upgrades]
  const complete = inputs.every(reading => !reading || (reading.state === 'value' && !reading.error))
  const outcomes = saved?.flatMap(({ items }) => items) ?? []
  const refused = outcomes.filter(({ status }) => status && status !== 'imported' && status !== 'existing')
  return {
    inputs, history, home, refused, items: outcomes.filter(({ status }) => status === 'imported'),
    // A nonempty list already enumerates the sessions. Otherwise wait for both parts of the sum.
    sessions: history?.length || (complete && saved ? importedSessionCount(saved, home?.historyImport?.imported) : undefined),
    missing: refused.length + (home?.upgradeIssues?.length ?? home?.oldSessionsSkipped ?? 0),
  }
}

/** An upgrade still copying, or waiting for disk space, is the row's news until it is over. */
function migrationState(t: ReturnType<typeof useTranslation<'main'>>['t'], home?: AgentHomeScan) {
  if (home?.migrationPreparation) return <AgentHomePreparationStatus preparation={home.migrationPreparation} />
  return home?.migrationSpace && t('agentHome.migrationSpaceNotice', { size: Math.ceil(home.migrationSpace.shortfallBytes / 100_000_000) / 10 })
}

function TasksResult({ sessions, home }: { sessions?: number; home?: AgentHomeScan }) {
  const { t } = useTranslation('main')
  return <>
    {!!sessions && <div>{t('settings.dataImport.importedSessions', { count: sessions })}</div>}
    {home?.nativeHistory && Object.values(home.nativeHistory).some(Boolean) && <div>{t('agentHome.nativeHistorySummary', home.nativeHistory)}</div>}
    {!home?.upgradeIssues && !!home?.oldSessionsSkipped && <div>{t('agentHome.oldSessionsSkipped', { count: home.oldSessionsSkipped })}</div>}
  </>
}

function ItemsResult({ category, count }: { category: string; count: number }) {
  const { t } = useTranslation('main')
  return count === 0 ? null : <>
    <div>{t('settings.dataImport.result', { count })}</div>
    {category === 'connectors' && <div>{t('settings.dataImport.configurationOnly')}</div>}
  </>
}

/** The first five rows, and the rest behind the storage page's "show all". */
function LongList({ children }: { children: ReactNode[] }) {
  const { t } = useTranslation('settings')
  const [all, setAll] = useState(false)
  return <>
    {all ? children : children.slice(0, 5)}
    {children.length > 5 && <Button variant="ghost" size="sm" onClick={() => setAll(!all)}>
      {all ? t('fileStorage.dashboard.showLess') : t('fileStorage.dashboard.showAll', { count: children.length })}
    </Button>}
  </>
}

/** Read-only history has no place in the sidebar: it is opened here. */
function KeptHistory({ provider, sessions }: { provider: ImportProvider; sessions: readonly ImportedSession[] | null }) {
  const { t } = useTranslation('main')
  return sessions && <LongList>{sessions.map(session => <SettingsRow key={session.sessionId} title={<span className="truncate" title={session.title}>{session.title}</span>}
    onClick={() => { provider.openImportedSession!(session, null).catch(() => notify({ tier: 'error', title: t('settings.dataImport.openFailed') })) }} />)}</LongList>
}

type RowsProps = { providers: readonly ImportProvider[]; ownerId: string; jobs: readonly ImportJob[]; results: Reading<readonly CategoryGroup[]> }

function SourceAction({ provider, reading, job, onImport }: {
  provider: ImportProvider; reading?: SourceReading; job?: ImportJob; onImport: (count: number) => void
}) {
  const { t } = useTranslation('main')
  const count = sourceCount(reading)
  if (job && isActiveImport(job)) return <ImportProgress jobs={[job]} label={provider.label} />
  if (count === 0) return null
  return (
    <Button variant="secondary" size="sm" disabled={!count} aria-label={t('settings.dataImport.importSource', { source: provider.label })}
      onClick={() => count && onImport(count)}>
      {t('settings.dataImport.action')}
    </Button>
  )
}

/**
 * A settings row whose detail rows fold out beneath it (a source's categories, a past import's items). The detail rows
 * are plain settings rows, indented to the row's title column.
 */
function FoldingRow({ label, open, onToggle, children, control, className, ...row }: Omit<SettingsRowProps, 'control'> & {
  label: string; open: boolean; onToggle: () => void; control?: ReactNode; children: ReactNode
}) {
  const id = useId()
  return (
    <>
      <SettingsRow {...row} className={className}
        control={<>{control}<IconButton aria-label={label} aria-expanded={open} aria-controls={id} onClick={onToggle}>
          <ChevronDown size={16} className="gg-import-chevron" data-open={open || undefined} /></IconButton></>} />
      <Collapse id={id} open={open} onOpenChange={(next) => { if (next !== open) onToggle() }}>
        <div className="gg-import-details">{children}</div>
      </Collapse>
    </>
  )
}

/** A source that writes its data out only when asked (Grok Bot): the message to send it, one click to copy. */
function ExportMessageRow({ source, message }: { source: string; message: string }) {
  const { t } = useTranslation('main')
  const { copied, confirm } = useCopyConfirmation(message)
  return (
    <SettingsRow title={t('settings.dataImport.exportMessage', { source })} description={t('settings.dataImport.exportMessageHint', { source })}
      className="gg-import-row" control={<Button variant="secondary" size="sm" onClick={() => { void copyTextWithFeedback(message).then(confirm, () => {}) }}>
        {copied ? <Check size={16} /> : null}{t(copied ? 'settings.dataImport.exportMessageCopied' : 'settings.dataImport.copyExportMessage')}</Button>} />
  )
}

function ImportRow({ job, ...row }: SettingsRowProps & { job?: ImportJob }) {
  return <SettingsRow {...row}
    data-cancellable={job?.state === 'running' || job?.state === 'queued' || undefined} data-kbd-scope="" className="gg-import-row" />
}

export type ModelImports = Reading<{ count: (source: string) => number; hasSaved?: (source: string) => boolean; open: (source: string) => void }>

function groupModels(id: string, models?: ModelImports) {
  if (!models || (id !== 'codex' && id !== 'claude-code')) return { models: undefined, modelSource: id, modelCount: 0 }
  const modelSource = LOCAL_SESSION_ENGINE_PROVIDER[id]
  const modelCount = models.state === 'value' && !models.error ? models.value.count(modelSource) : undefined
  return { models, modelSource, modelCount }
}

function ModelImportRow({ models, source, count, busy }: { models: ModelImports; source: string; count: number | undefined; busy: boolean }) {
  const { t } = useTranslation('main')
  const { translate } = useSessionMessages()
  return <ImportRow title={<>{translate('customModels.modelConfiguration')}{!!count && <span className="gg-settings-row-value">{count}</span>}</>}
    control={models.state === 'unknown' ? <span className="gg-import-progress" role="status">{t('settings.dataImport.reading')}</span>
      : models.state === 'error' || models.error ? <Button variant="secondary" size="sm" onClick={retryOf(models)}>{t('settings.dataImport.refresh')}</Button>
      : count ? <Button variant="secondary" size="sm" disabled={busy} onClick={() => models.value.open(source)}>{t('settings.dataImport.action')}</Button>
      : <span className="gg-import-progress" role="status">{models.value.hasSaved?.(source) ? t('settings.dataImport.imported') : translate('customModels.noPendingImports')}<Check size={16} /></span>} />
}

/** The upgrade could not bring this sign-in along, and the agent is still signed out: gone once the person signs in. */
function useNeedsSignIn(home: AgentHomeScan | undefined) {
  const { auth } = useAgentAuthStatus(home?.upgradeSignIn === 'relogin' ? home.providerId : null)
  return auth?.status.kind === 'unauthenticated'
}

function SignInNeeded({ home }: { home?: AgentHomeScan }) {
  const { t } = useTranslation('main')
  return useNeedsSignIn(home) ? <>{t('settings.dataImport.separator')}{t('settings.dataImport.signInNeeded')}</> : null
}

function SignInAgain({ home }: { home?: AgentHomeScan }) {
  const { translate } = useSessionMessages()
  return useNeedsSignIn(home) ? <Button variant="secondary" size="sm" onClick={() => openShellSettings('model')}>
    {translate('subscriptions.connections.signInAgain')}</Button> : null
}

/** This computer's app rows, under the Apps heading, each with what the upgrade to Gugu's own folders did for it. */
export function LocalImportSources({ modelImports, ...props }: RowsProps & { modelImports?: ModelImports }) {
  const { t } = useTranslation('main')
  const upgraded = useReplica(agentHomeUpgradeResults, [])
  const preparing = upgraded.state === 'value' && upgraded.value.some((home) => home.migrationPreparation)
  useEffect(() => {
    if (!preparing) return
    const timer = setInterval(() => {
      // The replica publishes read errors to the existing error UI.
      void agentHomeUpgradeResults.refresh().catch(() => {})
    }, 1000)
    return () => clearInterval(timer)
  }, [preparing])
  return (
    <SettingsGroup title={t('settings.dataImport.appTab')}
      footer={upgraded.state === 'error' && <p role="status" className="gg-import-meta">{t('agentHome.migrationReadFailed')}</p>}>
      <AppImportRows {...props} upgraded={upgraded} modelImports={modelImports} deviceId={null} deviceName={t('settings.dataImport.thisComputer')} />
    </SettingsGroup>
  )
}

/**
 * One row per app on a machine (null: this computer), its categories folding out beneath it: tasks, the terminal's own
 * configuration, skills, connectors, and on this computer its model configuration. The Apps tab and a machine on the
 * Devices tab show the same rows.
 */
function AppImportRows({ providers, ownerId, jobs, results, upgraded, modelImports, deviceId, deviceName }: RowsProps & {
  upgraded?: Reading<readonly AgentHomeScan[]>
  modelImports?: ModelImports; deviceId: string | null; deviceName: string
}) {
  const { t } = useTranslation('main')
  const [open, setOpen] = useState<string | null>(null)
  const { translate } = useSessionMessages()
  const [afterImports, setAfterImports] = useState<{ source: string; jobs: string[]; ownerId: string } | null>(null)
  useEffect(() => {
    if (afterImports && afterImports.ownerId !== ownerId) { setAfterImports(null); return }
    if (!afterImports || importJobs.getSnapshot().some(job => afterImports.jobs.includes(job.id) && isActiveImport(job))) return
    setAfterImports(null)
    if (modelImports?.state === 'value' && !modelImports.error) modelImports.value.open(afterImports.source)
  }, [afterImports, jobs, modelImports, ownerId])
  const sources = useSources(providers, deviceId)
  const keepers = providers.filter(provider => provider.listHistory)
  const histories = useReplicas(importedSourceHistory, keepers.map(({ id }) => [id]))
  const groups = groupImportProviders(providers)
  // Agents are not imported before the person says which group they go into (ImportGroupPrompt).
  const [asking, setAsking] = useState<{ source: string; count: number; run: (group: BirthGroup | null) => void } | null>(null)
  const start = (source: string, targets: readonly { provider: ImportProvider; count: number }[], after?: () => void) => {
    const run = (group: BirthGroup | null) => {
      for (const { provider, count } of targets) enqueueImport(ownerId, {
        devices: [{ deviceId, deviceName, count }], provider, ...(group && importsAgents(provider) && { group }),
      }, t)
      after?.()
    }
    const agents = targets.reduce((sum, { provider, count }) => sum + (importsAgents(provider) ? count : 0), 0)
    if (agents) setAsking({ source, count: agents, run })
    else run(null)
  }
  const picker = asking && <ImportGroupPrompt key="import-group-prompt" source={asking.source} count={asking.count}
    onClose={() => setAsking(null)} onPick={(group) => { setAsking(null); asking.run(group) }} />
  return [picker, ...groups.map(group => {
    const rows = group.providers.map(provider => sources.find(source => source.provider.id === provider.id)!)
    const { models, modelSource, modelCount } = groupModels(group.id, modelImports)
    const first = group.providers[0]!
    const kept = histories[keepers.indexOf(first)]
    const { inputs, history, home, items, refused, sessions, missing } = groupResult(group.providers, results, kept, upgraded)
    const { ready, total, absent, ...state } = groupReading(rows.map(({ reading }) => reading), modelCount, [models, ...inputs])
    const active = jobs.filter(job => isActiveImport(job) && group.providers.some(provider => provider.id === job.provider.id)
      && job.devices.some(device => device.deviceId === deviceId))
    if (absent && state.settled && !active.length && !sessions && !items.length && !missing) return null
    return (
      <FoldingRow key={group.id} label={group.label} title={group.label} className="gg-import-source"
        data-cancellable={active.length > 0 || undefined} data-kbd-scope=""
        description={migrationState(t, home) ?? <>{groupDescription(t, translate, { ...state, total, historyOnly: first.historyOnly, sessions,
            items: items.length, refused: missing })}<SignInNeeded home={home} /></>}
        leading={<ImportSourceIcon provider={first} />} open={open === group.id}
        onToggle={() => setOpen(open === group.id ? null : group.id)}
        control={<><SignInAgain home={home} />{active.length ? <ImportProgress jobs={active} label={group.label} /> : total === 0 ? null :
          <Button variant="secondary" size="sm" disabled={!ready}
            onClick={() => start(group.label, rows.flatMap(({ provider, reading }) => {
              const count = sourceCount(reading)
              return count ? [{ provider, count }] : []
            }), () => {
              if (!modelCount) return
              const ids = importJobs.getSnapshot().filter(job => job.ownerId === ownerId && isActiveImport(job) && group.providers.some(provider => provider.id === job.provider.id)).map(job => job.id)
              if (ids.length) setAfterImports({ source: modelSource, jobs: ids, ownerId })
              else if (models?.state === 'value') models.value.open(modelSource)
            })}>{t('settings.dataImport.importAll')}</Button>}</>}>
        {first.exportMessage && <ExportMessageRow source={group.label} message={first.exportMessage} />}
        {groupCategories(group.providers).map(category => {
          const source = rows.find(({ provider }) => (provider.category ?? 'tasks') === category)
          // A category with nothing behind it here (a terminal with no configuration to read) has no row.
          if (source?.reading?.state === 'value' && source.reading.value === null) return null
          const job = source ? findJob(jobs, source.provider.id, deviceId) : undefined
          const count = sourceCount(source?.reading)
          const cli = source?.provider.agentHome
          if (first.historyOnly && count === 0) return null
          return [
            <ImportRow key={category} title={<>{t(first.historyOnly ? 'settings.dataImport.sessions' : categoryLabelKey(category))}<span className="gg-settings-row-value">{count || ''}</span></>} job={job}
              description={<>
                {category === 'tasks' && !first.historyOnly && <TasksResult sessions={sessions} home={home} />}
                <ItemsResult category={category} count={items.filter(item => item.category === category).length} />
                {cli && <TerminalConfigurationDetail cli={cli} providerId={source.provider.id} machine={deviceId} />}
              </>}
              control={source ? source.reading?.state === 'error' ? (
                <Button variant="secondary" size="sm" title={importFailureDescription(source.reading.error) ?? t('settings.dataImport.readFailed')} onClick={retryOf(source.reading)}>
                  {t('settings.dataImport.refresh')}
                </Button>
              ) : <>{cli && <TerminalConfigurationReview cli={cli} providerId={source.provider.id} machine={deviceId} />}
                <SourceAction provider={source.provider} reading={source.reading} job={job}
                  onImport={(sourceTotal) => start(group.label, [{ provider: source.provider, count: sourceTotal }])} /></>
                : <span className="gg-import-meta">{t('settings.dataImport.categoryUnavailable')}</span>} />,
            <LongList key={`${category}:refused`}>{refused.filter(item => item.category === category).map(item => <SettingsRow key={`${category}:${item.id}`} title={item.title}
              control={<span className="gg-settings-row-value">{importFailureDescription(item.reason) ?? t(outcomeLabelKey(item.status, item.reason))}</span>} />)}</LongList>,
          ]
        })}
        <KeptHistory provider={first} sessions={history} />
        {models && <ModelImportRow models={models} source={modelSource} count={modelCount} busy={active.length > 0} />}
      </FoldingRow>
    )
  })]
}

/** Another machine picked in the settings' machine picker: that machine's app rows, the same rows as This computer. */
export function RemoteImportSources({ machine, ...props }: RowsProps & { machine: MachineChoice | undefined }) {
  const { t } = useTranslation('main')
  const { translate } = useSessionMessages()
  const connection = machine ? remoteHostsStore.connectionState(machine.id) : null
  const reason = machineUnavailableReason(connection ?? machine?.cloudComputer ?? null, machine?.label ?? null, translate, undefined,
    machine ? remoteHostsStore.device(machine.id)?.signInExpiredAt : undefined)
  return (
    <SettingsGroup title={t('settings.dataImport.deviceTab')} note={t('settings.dataImport.remoteDescription')}>
      {machine?.isOnline && !machine.cloudComputer
        ? <AppImportRows key={machine.id} {...props} deviceId={machine.id} deviceName={machine.label} />
        : <MachineConnectionEmpty reason={reason} onRetry={async () => {
          await devicesModel.refresh()
          const reading = devicesModel.peek()
          return reading.state === 'value' && !reading.error && reading.value.some(row => row.device_id === machine?.id && row.is_online)
        }} />}
    </SettingsGroup>
  )
}
