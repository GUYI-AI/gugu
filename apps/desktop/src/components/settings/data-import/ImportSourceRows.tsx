import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { importJobs } from './import-queue'
import { AgentHomePreparationStatus } from './AgentHomePreparationStatus'
import { categoryLabelKey, groupCategories, groupImportProviders } from './environment-import-view'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Clock, X } from '@/lib/icons'
import { useReplicas, retryOf } from '@/lib/replica'
import { importSourceCounts } from './import-replicas'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { SettingsGroup, SettingsNote, SettingsRow, type SettingsRowProps } from '../SettingsPrimitives'
import { SettingsSelect } from '../SettingsSelect'
import { Collapse } from '@/components/ui/Collapse'
import { AppIcon } from '@renderer/lib/components/app-icon'
import { AgentIcon } from '@renderer/lib/components/agent-icon'
import type { MachineChoice } from '@renderer/features/remote-hosts/machine-choice'
import type { ImportProvider } from './import-providers'
import { cancelImport, enqueueImport, isActiveImport, type ImportJob } from './import-queue'
import { importFailureDescription } from './import-failure-copy'
import { TerminalConfigurationDetail, TerminalConfigurationReview } from './AgentConfigImport'
import { copyTextWithFeedback } from '@/lib/copyTextWithFeedback'
import { useCopyConfirmation } from '@/hooks/useCopyConfirmation'

type SourceReading = ReturnType<typeof useReplicas<[string, string | null], Awaited<ReturnType<ImportProvider['scan']>>>>[number]

function useSources(providers: readonly ImportProvider[], deviceId: string | null, enabled: boolean) {
  const readings = useReplicas(importSourceCounts, enabled ? providers.map(({ id }) => [id, deviceId]) : [])
  const indexing = readings.some((reading) => reading.state === 'value' && reading.value?.pending)
  useEffect(() => {
    if (!indexing || !enabled) return
    const timer = setInterval(() => { void importSourceCounts.refresh(undefined, deviceId) }, 1200)
    return () => clearInterval(timer)
  }, [indexing, enabled, deviceId])
  return providers.map((provider, index) => {
    const reading = readings[index]
    // A failed refresh keeps the last count beside its error. That count is no longer true: show the error.
    return { provider, reading: reading?.state === 'value' && reading.error
      ? { state: 'error' as const, error: reading.error, retry: reading.retry } : reading }
  })
}

export function ImportSourceIcon({ provider }: { provider: ImportProvider }) {
  return (
    <span aria-hidden="true" className="gg-import-icon">
      <AppIcon id={provider.iconId} size={18} />
    </span>
  )
}

function ImportProgress({ job, label }: { job: ImportJob; label: string }) {
  const { t } = useTranslation('main')
  const { state } = job
  const pendingCancel = state === 'cancelling'
  const canCancel = state === 'queued' || state === 'running'
  const stateLabel = state === 'running' && job.preparation?.phase === 'history'
    ? <AgentHomePreparationStatus preparation={{ phase: 'history', startedAt: job.preparation.startedAt, attempt: 1 }} />
    : state === 'running' && job.total > 0 ? `${job.done}/${job.total}`
    : state === 'running' ? t('settings.dataImport.reading')
    : state === 'queued' ? t('settings.dataImport.queued')
    : pendingCancel ? t('settings.dataImport.cancelling')
    : state === 'cancelled' ? t('settings.dataImport.cancelled')
    : t('settings.dataImport.imported')
  return (
    <div className={canCancel ? 'gg-import-action' : undefined}>
      <span className="gg-import-progress" role="status">
        {stateLabel}
        {state === 'running' || pendingCancel ? <LoadingIndicator size="inline" /> :
          state === 'queued' ? <Clock size={16} /> : state === 'cancelled' ? <X size={16} /> : <Check size={16} />}
      </span>
      {canCancel && (
        <Button className="gg-import-cancel" variant="secondary" size="sm" onClick={() => cancelImport(job.id)} aria-label={t('settings.dataImport.cancelSource', { source: label })}>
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

function sourceDescription(t: ReturnType<typeof useTranslation<'main'>>['t'], reading?: SourceReading) {
  if (reading?.state === 'error') return importFailureDescription(reading.error) ?? t('settings.dataImport.readFailed')
  const count = sourceCount(reading)
  return count === undefined ? t('settings.dataImport.reading') : t('settings.dataImport.available', { count })
}

function groupDescription(t: ReturnType<typeof useTranslation<'main'>>['t'], group: {
  settled: boolean; failed: boolean; warning?: unknown; total?: number; historyOnly?: boolean
}) {
  if (!group.settled) return t('settings.dataImport.reading')
  if (group.failed || group.warning) return importFailureDescription(group.warning) ?? t('settings.dataImport.sourceIncomplete')
  if (group.total === undefined) return t('settings.dataImport.categoryUnavailable')
  return t(group.historyOnly ? 'settings.dataImport.readOnlyHistory' : 'settings.dataImport.environmentAvailable', { count: group.total })
}

type RowsProps = { providers: readonly ImportProvider[]; ownerId: string; jobs: readonly ImportJob[] }

function SourceAction({ provider, reading, ownerId, deviceId, deviceName, job }: {
  provider: ImportProvider; reading?: SourceReading; ownerId: string
  deviceId: string | null; deviceName: string; job?: ImportJob
}) {
  const { t } = useTranslation('main')
  const count = sourceCount(reading)
  if (job && isActiveImport(job)) return <ImportProgress job={job} label={provider.label} />
  if (job?.state === 'finished' && count === 0) return <ImportProgress job={job} label={provider.label} />
  return (
    <Button variant="secondary" size="sm" disabled={!count} aria-label={t('settings.dataImport.importSource', { source: provider.label })}
      onClick={() => count && enqueueImport(ownerId, { devices: [{ deviceId, deviceName, count }], provider }, t)}>
      {t('settings.dataImport.action')}
    </Button>
  )
}

/**
 * A settings row whose detail rows fold out beneath it (a source's categories, a past import's items). The detail rows
 * are plain settings rows, indented to the row's title column.
 */
export function FoldingRow({ label, open, onToggle, children, control, className, ...row }: Omit<SettingsRowProps, 'control'> & {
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
    data-cancellable={job?.state === 'running' || job?.state === 'queued' || undefined} className="gg-import-row" />
}

export type ModelImports = { count: (source: string) => number; hasSaved?: (source: string) => boolean; open: (source: string) => void; refresh?: () => void }

export function LocalImportSources({ providers, ownerId, jobs, modelImports }: RowsProps & { modelImports?: ModelImports }) {
  const { t } = useTranslation('main')
  const [open, setOpen] = useState<string | null>(null)
  const { translate } = useSessionMessages()
  const [afterImports, setAfterImports] = useState<{ source: string; jobs: string[]; ownerId: string } | null>(null)
  useEffect(() => {
    if (afterImports && afterImports.ownerId !== ownerId) { setAfterImports(null); return }
    if (!afterImports || importJobs.getSnapshot().some(job => afterImports.jobs.includes(job.id) && isActiveImport(job))) return
    setAfterImports(null)
    modelImports?.open(afterImports.source)
  }, [afterImports, jobs, modelImports, ownerId])
  const sources = useSources(providers, null, true)
  const groups = groupImportProviders(providers)
  return (
    <SettingsGroup title={t('settings.dataImport.appTab')}>
      {groups.map(group => {
        const rows = group.providers.map(provider => sources.find(source => source.provider.id === provider.id)!)
        const modelCount = modelImports?.count(group.id) ?? 0
        if (!modelCount && rows.every(({ reading }) => reading?.state === 'value' && reading.value === null)) return null
        const failed = rows.some(({ reading }) => reading?.state === 'error')
        // A source that could not be read says why (no permission, a refused file), not only that it is incomplete.
        const warning = rows.map(({ reading }) => reading?.state === 'error' ? reading.error
          : reading?.state === 'value' ? reading.value?.warning : undefined).find(Boolean)
        const settled = rows.every(({ reading }) => reading?.state === 'error'
          || (reading?.state === 'value' && (reading.value === null || sourceCount(reading) !== undefined)))
        const ready = rows.every(({ reading }) => sourceCount(reading) !== undefined || (reading?.state === 'value' && reading.value === null))
        const total = ready ? modelCount + rows.reduce((sum, { reading }) => sum + (sourceCount(reading) ?? 0), 0) : undefined
        const active = jobs.some(job => isActiveImport(job) && group.providers.some(provider => provider.id === job.provider.id))
        const first = group.providers[0]!
        return (
          <FoldingRow key={group.id} label={group.label} title={group.label} className="gg-import-source"
            description={groupDescription(t, { settled, failed, warning, total, historyOnly: first.historyOnly })}
            leading={<ImportSourceIcon provider={first} />} open={open === group.id}
            onToggle={() => setOpen(open === group.id ? null : group.id)}
            control={
              <Button variant="secondary" size="sm" disabled={!ready || !total || active}
                onClick={() => {
                  rows.forEach(({ provider, reading }) => {
                    const count = sourceCount(reading)
                    if (count) enqueueImport(ownerId, { devices: [{ deviceId: null, deviceName: t('settings.dataImport.thisComputer'), count }], provider }, t)
                  })
                  if (modelCount) {
                    const ids = importJobs.getSnapshot().filter(job => job.ownerId === ownerId && isActiveImport(job) && group.providers.some(provider => provider.id === job.provider.id)).map(job => job.id)
                    if (ids.length) setAfterImports({ source: group.id, jobs: ids, ownerId })
                    else modelImports?.open(group.id)
                  }
                }}>{t('settings.dataImport.importAll')}</Button>}>
            {first.exportMessage && <ExportMessageRow source={group.label} message={first.exportMessage} />}
            {groupCategories(group.providers).map(category => {
              const source = rows.find(({ provider }) => (provider.category ?? 'tasks') === category)
              // A category with nothing behind it here (a terminal with no configuration to read) has no row.
              if (source?.reading?.state === 'value' && source.reading.value === null) return null
              const job = source ? findJob(jobs, source.provider.id, null) : undefined
              const count = sourceCount(source?.reading)
              const cli = source?.provider.agentHome
              return (
                <ImportRow key={category} title={<>{t(first.historyOnly ? 'settings.dataImport.sessions' : categoryLabelKey(category))}<span className="gg-settings-row-value">{count === undefined ? '' : count}</span></>} job={job}
                  description={cli && <TerminalConfigurationDetail cli={cli} providerId={source.provider.id} />}
                  control={source ? source.reading?.state === 'error' ? (
                    <Button variant="secondary" size="sm" title={importFailureDescription(source.reading.error) ?? t('settings.dataImport.readFailed')} onClick={retryOf(source.reading)}>
                      {t('settings.dataImport.refresh')}
                    </Button>
                  ) : <>{cli && <TerminalConfigurationReview cli={cli} providerId={source.provider.id} />}
                    <SourceAction provider={source.provider} reading={source.reading} ownerId={ownerId} deviceId={null}
                      deviceName={t('settings.dataImport.thisComputer')} job={job} /></>
                    : <span className="gg-import-meta">{t('settings.dataImport.categoryUnavailable')}</span>} />
              )
            })}
            {modelImports && (group.id === 'codex' || group.id === 'claude-code') && <ImportRow title={<>{translate('customModels.modelConfiguration')}{modelCount > 0 && <span className="gg-settings-row-value">{modelCount}</span>}</>}
              control={modelCount > 0 ? <Button variant="secondary" size="sm" disabled={active} onClick={() => modelImports.open(group.id)}>{t('settings.dataImport.action')}</Button>
                : <span className="gg-import-progress" role="status">{modelImports.hasSaved?.(group.id) ? t('settings.dataImport.imported') : translate('customModels.noPendingImports')}<Check size={16} /></span>} />}
          </FoldingRow>
        )
      })}
    </SettingsGroup>
  )
}

function RemoteImportDevice({ machine, providers, ownerId, jobs }: RowsProps & { machine: MachineChoice }) {
  const { t } = useTranslation('main')
  const online = machine.isOnline && !machine.cloudComputer
  const sources = useSources(providers, machine.id, online)
  const visible = sources.filter(({ reading }) => reading?.state !== 'value' || reading.value !== null)
  const targets = visible.flatMap(({ provider, reading }) => {
    const count = sourceCount(reading)
    return count ? [{ provider, device: { deviceId: machine.id, deviceName: machine.label, count } }] : []
  })
  const active = jobs.filter((job) => isActiveImport(job) && job.devices.some((device) => device.deviceId === machine.id))
  const total = targets.reduce((sum, { device }) => sum + device.count, 0)
  const activeProgress = active.reduce((progress, job) => ({
    done: progress.done + job.done,
    total: progress.total + (job.total || job.devices.find((device) => device.deviceId === machine.id)?.count || 0),
  }), { done: 0, total: 0 })

  const scanning = visible.some(({ reading }) => !reading || reading.state === 'unknown' || (reading.state === 'value' && reading.value?.pending))
  if (!online) return <SettingsRow title={t('settings.dataImport.deviceUnavailable')} />
  return (
    <>
      <SettingsRow title={t('settings.dataImport.allCount', { count: total })}
        control={active.length > 0 ? <span className="gg-import-progress" role="status">
          {activeProgress.total > 0 ? `${activeProgress.done}/${activeProgress.total}` : t('settings.dataImport.remoteRunning')}
          <LoadingIndicator size="inline" />
        </span> : (
          <Button variant="secondary" size="sm" disabled={scanning || total === 0}
            onClick={() => targets.forEach(({ provider, device }) => enqueueImport(ownerId, { provider, devices: [device] }, t))}>
            {t('settings.dataImport.importAll')}
          </Button>
        )} />
      {visible.map(({ provider, reading }) => {
        const job = findJob(jobs, provider.id, machine.id)
        return (
          <ImportRow key={provider.id} job={job} leading={<span className="gg-import-icon"><AgentIcon id={provider.iconId} size={18} /></span>}
            title={provider.label} description={sourceDescription(t, reading)}
            control={<SourceAction provider={provider} reading={reading} ownerId={ownerId} deviceId={machine.id} deviceName={machine.label} job={job} />} />
        )
      })}
    </>
  )
}

export function RemoteImportSources({ machines, selectedMachine, onMachineChange, machineDetails, ...props }: RowsProps & {
  machines: readonly MachineChoice[]; selectedMachine?: string; onMachineChange?: (machine: string) => void; machineDetails?: (machine: string) => ReactNode
}) {
  const { t } = useTranslation('main')
  const [selected, setSelected] = useState<string | null>(null)
  const machine = selectedMachine === undefined ? machines.find(({ id }) => id === selected) ?? machines[0] : machines.find(({ id }) => id === selectedMachine)
  if (!machine) return <SettingsNote>{t('settings.dataImport.noDevices')}</SettingsNote>
  return (
    <><SettingsGroup title={t('settings.dataImport.deviceTab')} note={t('settings.dataImport.remoteDescription')}>
      <SettingsRow title={t('settings.dataImport.machineList')}
        description={machine.isOnline ? t('settings.dataImport.onlineStatus') : t('settings.dataImport.offlineStatus')}
        control={<SettingsSelect aria-label={t('settings.dataImport.machineList')} value={machine.id}
          onChange={(event) => { setSelected(event.target.value); onMachineChange?.(event.target.value) }}>
          {machines.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </SettingsSelect>} />
      <RemoteImportDevice key={machine.id} {...props} machine={machine} />
    </SettingsGroup>
    {machineDetails?.(machine.id)}</>
  )
}
