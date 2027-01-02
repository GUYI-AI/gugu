import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { openShellSettings } from '@renderer/lib/open-shell-settings'
import { formatDate, formatNumber, metadataSeparator } from '@/i18n'
import { useResourcePricing } from '@/lib/usage/useResourcePricing'
import { openPurchase } from '@/lib/billing/openPurchase'
import { takeLimitsReveal } from '@/lib/usage/limitsReveal'
import { AgentArchiveList } from './AgentArchiveList'
import type { ResourceItem, ResourceUsageData } from '@/lib/usage/resources'
import { useMobileShell } from '@/hooks/useMobileShell'
import { Button } from '../ui/Button'
import { SectionLabel } from '../ui/SectionLabel'
import { usageBytes } from './format'
import '@renderer/features/settings/subscriptions/subscriptions.css'

const desktop = ['agent_total', 'storage_bytes', 'groups_per_user', 'download_bytes', 'friends', 'devices', 'cloud_computers', 'tunnels']
const phone = ['agent_total', 'groups_per_user', 'friends', 'storage_bytes', 'download_bytes', 'devices', 'tunnels', 'cloud_computers']

function Action({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <Button variant="ghost" size="sm" className="gg-resource-action" onClick={onClick}>{children}</Button>
}

type Upgrade = ResourceUsageData['upgrade']
type Meter = ResourceItem & { limit: number }
type Capacity = { near: boolean; full: boolean; excess: number }

function AgentAdvice({ shared, near, full, excess }: Capacity & { shared: boolean }) {
  const { t } = useTranslation('settings')
  const [archiving, setArchiving] = useState(false)
  if (!near) return t(shared ? 'usage.resources.agentsHint' : 'usage.resources.ownAgentsHint')
  const archive = t('usage.resources.archive')
  return <>{excess ? t('usage.resources.existing', { amount: excess }) : full && t('usage.resources.full')}
    <Button variant="ghost" size="sm" className="gg-resource-action" aria-expanded={archiving}
      onClick={() => setArchiving(!archiving)}>{archive}</Button>
    {!excess && t('usage.resources.freeSpace')}
    {archiving && <AgentArchiveList />}</>
}

type ResourceAdviceProps = Capacity & { row: Meter; upgrade: Upgrade }

function GroupAdvice({ row, upgrade, near, full, excess }: ResourceAdviceProps) {
  const { t } = useTranslation('settings')
  const pricing = useResourcePricing()
  const over = excess ? t('usage.resources.existing', { amount: excess }) : null
  if (pricing && upgrade?.groups_label && upgrade.groups_per_user != null
    && upgrade.groups_per_user > Math.max(row.limit, row.used + row.reserved)) {
    if (!near) return t('usage.resources.groupOffer', { label: upgrade.groups_label, amount: upgrade.groups_per_user })
    return <>{over || (full && t('usage.resources.full'))}<Button variant="ghost" size="sm" className="gg-resource-action" onClick={() => openPurchase()}>
      {t('usage.resources.upgrade', { label: upgrade.groups_label })}</Button>{t('usage.resources.groupCapacity', { amount: upgrade.groups_per_user })}</>
  }
  if (!near) return t('usage.resources.groupsHint')
  if (excess) return t('usage.resources.existingAlone', { amount: excess })
  return full ? t('usage.resources.groupsFull') : t('usage.resources.groupsNear')
}

function DeviceAdvice({ row, upgrade, near, full, excess }: ResourceAdviceProps) {
  const { t } = useTranslation('settings')
  if (row.key === 'cloud_computers') {
    if (row.limit !== 0) return t('usage.resources.cloudHint')
    return upgrade?.cloud_computers ? t('usage.resources.cloudOffer', { amount: upgrade.cloud_computers })
      : t('usage.resources.excludedHint')
  }
  if (row.key === 'tunnels') return excess ? t('usage.resources.devicesOver', { amount: excess }) : t('usage.resources.tunnelsHint')
  if (!near) return t('usage.resources.devicesHint')
  return excess ? t('usage.resources.devicesOver', { amount: excess })
    : <>{full && t('usage.resources.full')}<Action onClick={() => openShellSettings('devices')}>{t('usage.resources.remove')}</Action>{t('usage.resources.freeSpace')}</>
}

function Advice({ row, upgrade, near, full }: { row: Meter; upgrade: Upgrade; near: boolean; full: boolean }) {
  const { t } = useTranslation('settings')
  const excess = Math.max(0, row.used + row.reserved - row.limit)
  const capacity = { near, full, excess }
  switch (row.key) {
    case 'agent_total':
      return <AgentAdvice shared={row.shared} {...capacity} />
    case 'groups_per_user':
      return <GroupAdvice row={row} upgrade={upgrade} {...capacity} />
    case 'friends':
      return excess ? t('usage.resources.friendsOver', { amount: excess }) : full ? t('usage.resources.friendsFull') : t('usage.resources.friendsHint')
    case 'storage_bytes':
      return near ? <>{full && t('usage.resources.storageFull')}<Action onClick={() => openShellSettings('files')}>{t('usage.resources.manageFiles')}</Action></>
        : t('usage.resources.storageHint')
    case 'download_bytes': {
      if (!row.resets_at) return null
      const time = formatDate(row.resets_at, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      return full && !row.observe_only ? t('usage.resources.downloadFull', { time }) : t('usage.resources.reset', { time })
    }
    case 'devices':
    case 'tunnels':
    case 'cloud_computers':
      return <DeviceAdvice row={row} upgrade={upgrade} {...capacity} />
    default:
      return row.message
  }
}

function ResourceFigure({ row, used }: { row: Meter; used: number }) {
  const { t } = useTranslation('settings')
  const cap = row.limit
  const device = ['devices', 'tunnels', 'cloud_computers'].includes(row.key)
  const total = row.unit === 'bytes' ? usageBytes(cap)
    : device ? t('usage.resources.machines', { amount: formatNumber(cap) }) : formatNumber(cap)
  const current = row.unit === 'bytes' ? usageBytes(used) : formatNumber(used)
  const unit = row.unit === 'bytes' && current.split(' ')[1]
  const number = unit && total.endsWith(' ' + unit) ? current.split(' ')[0] : current
  return <>{number}<small> / {total}</small></>
}

// Phone meters already show the cap and its warning color. Keep deadlines, actions and consequences.
function needsPhoneNote(row: Meter, near: boolean, full: boolean, upgrade: Upgrade) {
  const excess = row.used + row.reserved > row.limit
  switch (row.key) {
    case 'download_bytes': return !!row.resets_at
    case 'agent_total':
    case 'storage_bytes':
    case 'devices': return near
    case 'groups_per_user': return full || (near && !!upgrade?.groups_label && (upgrade.groups_per_user ?? 0) > row.limit)
    case 'friends': return full
    case 'tunnels': return excess
    case 'cloud_computers': return row.limit > 0 || excess
    default: return !!row.message
  }
}

function ResourceNote({ row, near, full, upgrade, mobile }: {
  row: Meter; near: boolean; full: boolean; upgrade: Upgrade; mobile: boolean
}) {
  const { t } = useTranslation('settings')
  const advice = !mobile || needsPhoneNote(row, near, full, upgrade)
  if (!advice && !row.observe_only) return null
  return <div className="gg-resource-note" role={row.warning || full ? 'status' : undefined}>
    {advice && <Advice row={row} near={near} full={full} upgrade={upgrade} />}
    {row.observe_only && <>{advice && metadataSeparator()}{t('usage.resources.observe')}</>}
  </div>
}

function Cell({ row, upgrade, mobile }: { row: Meter; upgrade: Upgrade; mobile: boolean }) {
  const { t } = useTranslation('settings')
  const used = row.used + row.reserved
  const cap = row.limit
  const unavailable = cap === 0 && used === 0
  const full = !unavailable && used >= cap
  const near = full || (cap > 1 && used >= cap * 0.8)
  // An agent counted in an organization's pool keeps the organization's word for it.
  const names = row.key === 'agent_total' && row.shared ? 'labels' : 'names'
  const label = t(`usage.resources.${names}.${row.key}`, { defaultValue: row.label })
  return (
    <div className="gg-resource-cell" data-resource={row.key} data-level={full && !row.observe_only ? 'full' : near ? 'near' : undefined}>
      <div className="gg-resource-pair">
        <span>{label}</span>
        <span className="subscription-figure">
          {unavailable ? <small>{t('usage.resources.excluded')}</small> : <ResourceFigure row={row} used={used} />}
        </span>
      </div>
      {cap > 0 && <progress className="gg-resource-meter" aria-label={label} value={Math.min(used, cap)} max={cap} />}
      <ResourceNote row={row} near={near} full={full} upgrade={upgrade} mobile={mobile} />
    </div>
  )
}

/** Limits come from this account's server. File size is a per-upload constraint, not a cumulative meter. */
export function PersonalResources({ data }: { data: ResourceUsageData }) {
  const { t } = useTranslation('settings')
  const mobile = useMobileShell()
  const pricing = useResourcePricing()
  const order = mobile ? phone : desktop
  // A meter the server sets no limit on is not drawn.
  const rows = data.items.filter((row): row is Meter => row.key !== 'file_bytes' && row.limit !== null)
    .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
  const group = data.group_limits
  const file = data.items.find((row) => row.key === 'file_bytes')
  const title = t('usage.resources.title')
  const section = useRef<HTMLElement>(null)
  // The full subscription page scrolls to the meters when opened from a capacity warning.
  useEffect(() => { if (takeLimitsReveal()) section.current?.scrollIntoView?.({ block: 'start' }) }, [])
  return (
    <section ref={section} className="gg-resource-usage" aria-label={title} data-testid="resource-usage">
      {(!mobile || pricing) && <div className="gg-resource-pair">
        {!mobile && <SectionLabel>{title}</SectionLabel>}
        {pricing && <span className="gg-resource-note"><a className="gg-resource-action" target="_blank" rel="noreferrer" href={pricing}>{t('usage.resources.compare')}</a></span>}
      </div>}
      <div className="gg-resource-grid" data-phone={mobile || undefined}>
        {rows.map((row) => <Cell key={row.key} mobile={mobile} row={row} upgrade={pricing ? data.upgrade : null} />)}
      </div>
      <p className="gg-resource-foot">
        {group?.group_members != null && group.group_bots != null &&
          t('usage.resources.groupNote', { members: group.group_members, bots: group.group_bots })}
        {file && <span data-resource={file.key}>
          {file.limit === null ? t('usage.resources.noFileLimit') : t('usage.resources.fileNote', { amount: usageBytes(file.limit) })}
        </span>}
      </p>
    </section>
  )
}
