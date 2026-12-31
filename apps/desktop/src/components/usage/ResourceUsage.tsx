import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useContext, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { formatAttachmentSize } from '@gugu/core/shared/ui/attachmentModels'
import { formatDate, formatNumber, metadataSeparator } from '@/i18n'
import { retryOf, useReplica } from '@/lib/replica'
import { SurfaceShownContext } from '@/lib/retainedSurface'
import { resourceUsage, type ResourceItem, type ResourceScope } from '@/lib/usage/resources'
import { AwaitingNetwork } from '../connection/LinkDown'
import { ReadFailed } from '../ui/ReadFailed'
import { SectionLabel } from '../ui/SectionLabel'
import { Unknown } from '../ui/Unknown'
import { usageBytes } from './format'
import { PersonalResources } from './PersonalResources'
import './resource-usage.css'

type Props = {
  groupId?: string
  scope?: ResourceScope
  overview?: boolean
  caption?: ReactNode
  fullAction?: ReactNode
  /** Only claim warnings for the meters visible on this page. */
  keys?: readonly string[]
}

const SHARED_ORDER = ['agent_total', 'storage_bytes', 'download_bytes', 'devices', 'tunnels']

function useUsageTitle(overview: boolean | undefined, groupId: string | undefined, scope: ResourceScope) {
  const { t } = useTranslation('settings')
  return overview ? t('usage.resources.title') : groupId ? t('usage.resources.group')
    : scope === 'shared' ? t('usage.resources.shared') : t('usage.resources.personal')
}

export function ResourceUsage({ groupId, scope = 'all', keys, overview, caption, fullAction }: Props) {
  const { t } = useTranslation('settings')
  const phone = useMobileShell()
  const shown = useContext(SurfaceShownContext)
  const reading = useReplica(resourceUsage, shown ? [groupId ?? null, groupId ? 'all' : scope, true, keys] : null)
  const title = useUsageTitle(overview, groupId, scope)
  let body, atCapacity = false
  if (reading.state === 'unknown') {
    body = <AwaitingNetwork><Unknown className="w-full" /></AwaitingNetwork>
  } else if (reading.state === 'error' || reading.error) {
    body = <ReadFailed kind="block" message={t('usage.unread')} onRetry={retryOf(reading)} />
  } else {
    if (overview) return <PersonalResources data={reading.value} />
    const rows = reading.value.items.filter((row) => !keys || keys.includes(row.key))
    if (!rows.length) return null
    atCapacity = rows.some(row => !row.observe_only && row.limit !== null && row.used + row.reserved >= row.limit)
    if (scope === 'shared') rows.sort((a, b) => SHARED_ORDER.indexOf(a.key) - SHARED_ORDER.indexOf(b.key))
    const meters = rows.map((row) => groupId ? <GroupResourceRow key={row.key} row={row} />
      : <ResourceCell key={row.key} row={row} showShared={scope === 'all'} />)
    body = groupId ? meters : <div className="gg-resource-grid" data-phone={phone || undefined}>{meters}</div>
  }
  return (
    <section className="gg-resource-usage" aria-label={title} data-group={groupId ? '' : undefined} data-testid="resource-usage">
      {!keys && <SectionLabel trailing={atCapacity && fullAction ? fullAction : t('usage.resources.columns')}>{title}</SectionLabel>}
      {caption && <div className="gg-resource-note">{caption} {atCapacity && t('usage.resources.pooledExisting')}</div>}
      {body}
    </section>
  )
}

function sharedStorageWarning(row: ResourceItem) {
  if (row.key !== 'storage_bytes' || !row.shared || row.observe_only || !row.warning || !row.action || row.limit === null) return
  return { used: usageBytes(row.used + row.reserved), limit: usageBytes(row.limit), action: row.action }
}

function useResourceNote(row: ResourceItem, showShared: boolean, full: boolean) {
  const { t } = useTranslation('settings')
  const amount = row.unit === 'bytes' ? usageBytes : formatNumber
  const pooled = row.shared && showShared && t('usage.resources.pooled')
  const reserved = row.reserved > 0 && t('usage.resources.reserved', { amount: amount(row.reserved) })
  const reset = row.resets_at && t('usage.resources.resetSentence', {
    time: formatDate(row.resets_at, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
  })
  const details = [pooled, reserved, reset].filter(Boolean).join(metadataSeparator())
  if (row.observe_only && row.key === 'download_bytes' && full) {
    const message = row.overage > 0
      ? t('usage.resources.overage', { amount: amount(row.overage) }) : t('usage.resources.keepDownloading')
    return {
      message: reset ? t('usage.resources.downloadAndReset', { notice: message, reset }) : message,
      details: [pooled, reserved].filter(Boolean).join(metadataSeparator()),
    }
  }
  if (row.key === 'storage_bytes' && full && !row.shared && !row.observe_only) {
    return { message: t('usage.resources.personalStorageFull'), details }
  }
  const warning = sharedStorageWarning(row)
  if (warning) return { message: t('usage.resources.sharedStorageUsage', warning), details }
  const message = (row.warning || full) && (resourceLimitMessage(row.message) ?? row.message)
  return { message, details }
}

function useResourceHint(row: ResourceItem, near: boolean) {
  const { t } = useTranslation('settings')
  if (near && row.action) return row.action
  const hints: Record<string, string> = {
    agent_total: t('usage.resources.agentsHint'),
    groups_per_user: t('usage.resources.groupsHint'),
    friends: t('usage.resources.friendsHint'),
    devices: t('usage.resources.devicesHint'),
    tunnels: t('usage.resources.tunnelsHint'),
    storage_bytes: t(row.shared ? 'usage.resources.sharedStorageHint' : 'usage.resources.storageHint'),
  }
  return hints[row.key]
}

function ResourceCell({ row, showShared }: { row: ResourceItem; showShared: boolean }) {
  const { t } = useTranslation('settings')
  const amount = row.unit === 'bytes' ? formatAttachmentSize : formatNumber
  const used = row.used + row.reserved
  const full = row.limit !== null && used >= row.limit
  const near = row.limit !== null && row.limit > 0 && used * 5 >= row.limit * 4
  const { message, details } = useResourceNote(row, showShared, full)
  const guidance = useResourceHint(row, near)
  const remaining = near && !full && row.limit !== null
    ? t('usage.resources.remaining', { amount: amount(row.limit - used) }) : null
  const label = t(`usage.resources.labels.${row.key}`, { defaultValue: row.label })
  if (row.key === 'file_bytes') {
    return <div className="gg-resource-cell" data-resource={row.key}>
      <div className="gg-resource-pair">
        <span>{label}</span>
        <span className="subscription-figure">{row.limit === null ? t('usage.resources.unlimited') : usageBytes(row.limit)}</span>
      </div>
    </div>
  }
  return <div className="gg-resource-cell" data-resource={row.key} data-level={full ? 'full' : near ? 'near' : undefined}>
    <div className="gg-resource-pair">
      <span>{label}</span>
      <span className="subscription-figure">
        {amount(used)} <small>/ {row.limit === null ? t('usage.resources.unlimited') : amount(row.limit)}</small>
      </span>
    </div>
    {row.limit !== null && row.limit > 0 && <progress className="gg-resource-meter" aria-label={label} value={Math.min(used, row.limit)} max={row.limit} />}
    <div className="gg-resource-note" role={message ? 'status' : undefined}>
      {[remaining, message || guidance, details].filter(Boolean).join(' ')}
    </div>
  </div>
}

function GroupResourceRow({ row }: { row: ResourceItem }) {
  const { t } = useTranslation('settings')
  const amount = formatNumber
  const used = row.used + row.reserved
  const full = row.limit !== null && used >= row.limit
  const { message, details } = useResourceNote(row, false, full)
  const label = t(`usage.resources.labels.${row.key}`, { defaultValue: row.label })
  return (
    <div className="gg-resource-row" data-resource={row.key} data-full={full && !row.observe_only || undefined}>
      <div className="gg-resource-line">
        <span>{label}</span>
        {row.limit !== null && row.limit > 0 && <progress aria-label={label} value={Math.min(used, row.limit)} max={row.limit} />}
        <span className="gg-resource-value">
          {amount(used)} <span>/ {row.limit === null ? t('usage.resources.unlimited') : amount(row.limit)}</span>
        </span>
      </div>
      {details && <div className="gg-resource-note">{details}</div>}
      {message && <div role="status" className="gg-resource-message">{message}</div>}
    </div>
  )
}
