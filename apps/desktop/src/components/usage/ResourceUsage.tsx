import { useContext } from 'react'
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
import { PersonalResources } from './PersonalResources'
import './resource-usage.css'

type Props = {
  groupId?: string
  scope?: ResourceScope
  overview?: boolean
  /** Only claim warnings for the meters visible on this page. */
  keys?: readonly string[]
}

const SHARED_ORDER = ['agent_total', 'storage_bytes', 'download_bytes', 'devices', 'tunnels']

export function ResourceUsage({ groupId, scope = 'all', keys, overview }: Props) {
  const { t } = useTranslation('settings')
  const shown = useContext(SurfaceShownContext)
  const reading = useReplica(resourceUsage, shown ? [groupId ?? null, groupId ? 'all' : scope, true, keys] : null)
  const title = overview ? t('usage.resources.title') : groupId ? t('usage.resources.group')
    : scope === 'shared' ? t('usage.resources.shared') : t('usage.resources.personal')
  let body
  if (reading.state === 'unknown') {
    body = <AwaitingNetwork><Unknown className="w-full" /></AwaitingNetwork>
  } else if (reading.state === 'error' || reading.error) {
    body = <ReadFailed kind="block" message={t('usage.unread')} onRetry={retryOf(reading)} />
  } else {
    if (overview) return <PersonalResources data={reading.value} />
    const rows = reading.value.items.filter((row) => !keys || keys.includes(row.key))
    if (!rows.length) return null
    if (scope === 'shared') rows.sort((a, b) => SHARED_ORDER.indexOf(a.key) - SHARED_ORDER.indexOf(b.key))
    body = rows.map((row) => <ResourceRow key={row.key} row={row} showShared={scope === 'all'} />)
  }
  return (
    <section className="gg-resource-usage" aria-label={title} data-group={groupId ? '' : undefined} data-testid="resource-usage">
      {!keys && <SectionLabel trailing={t('usage.resources.columns')}>{title}</SectionLabel>}
      {body}
    </section>
  )
}

function ResourceRow({ row, showShared }: { row: ResourceItem; showShared: boolean }) {
  const { t } = useTranslation('settings')
  const amount = row.unit === 'bytes' ? formatAttachmentSize : formatNumber
  const used = row.used + row.reserved
  const full = row.limit !== null && used >= row.limit
  const label = t(`usage.resources.labels.${row.key}`, { defaultValue: row.label })
  const details = [
    row.shared && showShared && t('usage.resources.pooled'),
    row.reserved > 0 && t('usage.resources.reserved', { amount: amount(row.reserved) }),
    row.observe_only && (row.overage > 0 ? t('usage.resources.overage', { amount: amount(row.overage) }) : t('usage.resources.observe')),
    row.resets_at && t('usage.resources.reset', {
      time: formatDate(row.resets_at, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    }),
  ].filter(Boolean).join(metadataSeparator())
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
      {(row.warning || full) && row.message && <div role="status" className="gg-resource-message">{row.message}</div>}
    </div>
  )
}
