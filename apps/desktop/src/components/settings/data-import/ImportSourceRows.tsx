import { AgentHomePreparationStatus } from './AgentHomePreparationStatus'
import { ENVIRONMENT_IMPORT_CATEGORIES } from '@shared/core/session-import/environment-import'
import { categoryLabelKey, groupImportProviders } from './environment-import-view'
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

type SourceReading = ReturnType<typeof useReplicas<[string, string | null], Awaited<ReturnType<ImportProvider['scan']>>>>[number]

function useSources(providers: readonly ImportProvider[], deviceId: string | null, enabled: boolean) {
  const readings = useReplicas(importSourceCounts, enabled ? providers.map(({ id }) => [id, deviceId]) : [])
  const indexing = readings.some((reading) => reading.state === 'value' && reading.value?.pending)
  useEffect(() => {
    if (!indexing || !enabled) return
    const timer = setInterval(() => { void importSourceCounts.refresh(undefined, deviceId) }, 1200)
    return () => clearInterval(timer)
  }, [indexing, enabled, deviceId])
  return providers.map((provider, index) => ({ provider, reading: readings[index] }))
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

function ImportRow({ label, job, children }: { label: ReactNode; job?: ImportJob; children: ReactNode }) {
  return (
    <SettingsRow title={label} control={children}
      data-cancellable={job?.state === 'running' || job?.state === 'queued' || undefined} className="gg-import-row" />
  )
}

type ImportSource = ReturnType<typeof useSources>[number]

function summarizeLocalSources(rows: readonly ImportSource[]) {
  if (rows.every(({ reading }) => reading?.state === 'value' && reading.value === null)) return null
  const failed = rows.some(({ reading }) => reading?.state === 'error')
  const settled = rows.every(({ reading }) => reading?.state === 'error'
    || (reading?.state === 'value' && (reading.value === null || sourceCount(reading) !== undefined)))
  const ready = rows.every(({ reading }) => sourceCount(reading) !== undefined)
  const total = ready ? rows.reduce((sum, { reading }) => sum + sourceCount(reading)!, 0) : undefined
  return { failed, settled, ready, total }
}

function renderLocalCategories(
  first: ImportProvider,
  rows: readonly ImportSource[],
  jobs: readonly ImportJob[],
  ownerId: string,
  t: ReturnType<typeof useTranslation<'main'>>['t'],
) {
  return (first.historyOnly ? ['tasks'] as const : ENVIRONMENT_IMPORT_CATEGORIES).map(category => {
    const source = rows.find(({ provider }) => (provider.category ?? 'tasks') === category)
    const job = source ? findJob(jobs, source.provider.id, null) : undefined
    const count = sourceCount(source?.reading)
    return (
      <ImportRow key={category} label={<>{t(first.historyOnly ? 'settings.dataImport.sessions' : categoryLabelKey(category))}<span className="gg-settings-row-value">{count === undefined ? '' : count}</span></>} job={job}>
        {source ? source.reading?.state === 'error' ? (
          <Button variant="secondary" size="sm" title={importFailureDescription(source.reading.error) ?? t('settings.dataImport.readFailed')} onClick={retryOf(source.reading)}>
            {t('settings.dataImport.refresh')}
          </Button>
        ) : <SourceAction provider={source.provider} reading={source.reading} ownerId={ownerId} deviceId={null}
          deviceName={t('settings.dataImport.thisComputer')} job={job} />
          : <span className="gg-import-meta">{t('settings.dataImport.categoryUnavailable')}</span>}
      </ImportRow>
    )
  })
}

export function LocalImportSources({ providers, ownerId, jobs }: RowsProps) {
  const { t } = useTranslation('main')
  const [open, setOpen] = useState<string | null>(null)
  const sources = useSources(providers, null, true)
  const groups = groupImportProviders(providers)
  return (
    <SettingsGroup title={t('settings.dataImport.appTab')}>
      {groups.map(group => {
        const rows = group.providers.map(provider => sources.find(source => source.provider.id === provider.id)!)
        const summary = summarizeLocalSources(rows)
        if (!summary) return null
        const { failed, settled, ready, total } = summary
        const active = jobs.some(job => isActiveImport(job) && group.providers.some(provider => provider.id === job.provider.id))
        const first = group.providers[0]!
        return (
          <FoldingRow key={group.id} label={group.label} title={group.label} className="gg-import-source"
            description={!settled ? t('settings.dataImport.reading')
              : failed ? t('settings.dataImport.sourceIncomplete') : total === undefined ? t('settings.dataImport.categoryUnavailable') : t(first.historyOnly ? 'settings.dataImport.readOnlyHistory' : 'settings.dataImport.environmentAvailable', { count: total })}
            leading={<ImportSourceIcon provider={first} />} open={open === group.id}
            onToggle={() => setOpen(open === group.id ? null : group.id)}
            control={
              <Button variant="secondary" size="sm" disabled={!ready || !total || active}
                onClick={() => rows.forEach(({ provider, reading }) => {
                  const count = sourceCount(reading)
                  if (count) enqueueImport(ownerId, { devices: [{ deviceId: null, deviceName: t('settings.dataImport.thisComputer'), count }], provider }, t)
                })}>{t('settings.dataImport.importAll')}</Button>}>
            {renderLocalCategories(first, rows, jobs, ownerId, t)}
          </FoldingRow>
        )
      })}
    </SettingsGroup>
  )
}

function summarizeRemoteSources(machine: MachineChoice, sources: readonly ImportSource[], jobs: readonly ImportJob[]) {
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
  return { visible, targets, active, total, activeProgress, scanning }
}

function RemoteImportDevice({ machine, providers, ownerId, jobs }: RowsProps & { machine: MachineChoice }) {
  const { t } = useTranslation('main')
  const online = machine.isOnline && !machine.cloudComputer
  const sources = useSources(providers, machine.id, online)
  const { visible, targets, active, total, activeProgress, scanning } = summarizeRemoteSources(machine, sources, jobs)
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
          <SettingsRow key={provider.id} leading={<span className="gg-import-icon"><AgentIcon id={provider.iconId} size={18} /></span>}
            title={provider.label} description={sourceDescription(t, reading)}
            data-cancellable={job?.state === 'running' || job?.state === 'queued' || undefined} className="gg-import-row"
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
