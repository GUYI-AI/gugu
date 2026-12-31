import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { openShellSettings } from '@renderer/lib/open-shell-settings'
import { formatDate, formatNumber, metadataSeparator } from '@/i18n'
import { useResourcePricing } from '@/lib/usage/useResourcePricing'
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
type Capacity = { near: boolean; full: boolean; excess: number }

function AgentAdvice({ near, full, excess }: Capacity) {
  const { t } = useTranslation('settings')
  const [archiving, setArchiving] = useState(false)
  if (!near) return t('usage.resources.agentsHint')
  const archive = t('usage.resources.archive')
  return <>{excess ? t('usage.resources.existing', { amount: excess }) : full && t('usage.resources.full')}
    <Button variant="ghost" size="sm" className="gg-resource-action" aria-expanded={archiving}
      onClick={() => setArchiving(!archiving)}>{archive}</Button>
    {!excess && t('usage.resources.freeSpace')}
    {archiving && <AgentArchiveList />}</>
}

type ResourceAdviceProps = Capacity & { row: ResourceItem; upgrade: Upgrade }

function GroupAdvice({ row, upgrade, near, full, excess }: ResourceAdviceProps) {
  const { t } = useTranslation('settings')
  const pricing = useResourcePricing()
  const over = excess ? t('usage.resources.existing', { amount: excess }) : null
  if (pricing && upgrade?.label && upgrade.groups_per_user != null && row.limit !== null
    && upgrade.groups_per_user > Math.max(row.limit, row.used + row.reserved)) {
    if (!near) return t('usage.resources.groupOffer', { label: upgrade.label, amount: upgrade.groups_per_user })
    return <>{over || (full && t('usage.resources.full'))}<a className="gg-resource-action" target="_blank" rel="noreferrer" href={pricing}>
      {t('usage.resources.upgrade', { label: upgrade.label })}</a>{t('usage.resources.groupCapacity', { amount: upgrade.groups_per_user })}</>
  }
  if (!near) return t('usage.resources.groupsHint')
  if (excess) return t('usage.resources.existingAlone', { amount: excess })
  return full ? t('usage.resources.groupsFull') : t('usage.resources.groupsNear')
}

function DeviceAdvice({ row, upgrade, near, full, excess }: ResourceAdviceProps) {
  const { t } = useTranslation('settings')
  if (row.key === 'cloud_computers') {
    if (row.limit !== 0) return t('usage.resources.cloudHint')
    return upgrade?.label && upgrade.cloud_computers ? t('usage.resources.cloudOffer', { label: upgrade.label, amount: upgrade.cloud_computers })
      : t('usage.resources.excludedHint')
  }
  if (row.key === 'tunnels') return excess ? t('usage.resources.devicesOver', { amount: excess }) : t('usage.resources.tunnelsHint')
  if (!near) return t('usage.resources.devicesHint')
  return excess ? t('usage.resources.devicesOver', { amount: excess })
    : <>{full && t('usage.resources.full')}<Action onClick={() => openShellSettings('devices')}>{t('usage.resources.remove')}</Action>{t('usage.resources.freeSpace')}</>
}

function Advice({ row, upgrade, near, full }: { row: ResourceItem; upgrade: Upgrade; near: boolean; full: boolean }) {
  const { t } = useTranslation('settings')
  const excess = row.limit === null ? 0 : Math.max(0, row.used + row.reserved - row.limit)
  const capacity = { near, full, excess }
  switch (row.key) {
    case 'agent_total':
      return <AgentAdvice {...capacity} />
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

function ResourceFigure({ row, used }: { row: ResourceItem; used: number }) {
  const { t } = useTranslation('settings')
  const cap = row.limit
  const device = ['devices', 'tunnels', 'cloud_computers'].includes(row.key)
  const total = cap === null ? t('usage.resources.unlimited') : row.unit === 'bytes' ? usageBytes(cap)
    : device ? t('usage.resources.machines', { amount: formatNumber(cap) }) : formatNumber(cap)
  const current = row.unit === 'bytes' ? usageBytes(used) : formatNumber(used)
  const unit = row.unit === 'bytes' && current.split(' ')[1]
  const number = unit && total.endsWith(' ' + unit) ? current.split(' ')[0] : current
  return <>{number}<small> / {total}</small></>
}

function Cell({ row, upgrade }: { row: ResourceItem; upgrade: Upgrade }) {
  const { t } = useTranslation('settings')
  const used = row.used + row.reserved
  const cap = row.limit
  const unavailable = cap === 0 && used === 0
  const full = !unavailable && cap !== null && used >= cap
  const near = full || (cap !== null && cap > 1 && used >= cap * 0.8)
  const label = t(`usage.resources.names.${row.key}`, { defaultValue: row.label })
  return (
    <div className="gg-resource-cell" data-resource={row.key} data-level={full && !row.observe_only ? 'full' : near ? 'near' : undefined}>
      <div className="gg-resource-pair">
        <span>{label}</span>
        <span className="subscription-figure">
          {unavailable ? <small>{t('usage.resources.excluded')}</small> : <ResourceFigure row={row} used={used} />}
        </span>
      </div>
      {cap !== null && cap > 0 && <progress className="gg-resource-meter" aria-label={label} value={Math.min(used, cap)} max={cap} />}
      <div className="gg-resource-note" role={row.warning || full ? 'status' : undefined}>
        <Advice row={row} near={near} full={full} upgrade={upgrade} />
        {row.observe_only && <>{metadataSeparator()}{t('usage.resources.observe')}</>}
      </div>
    </div>
  )
}

/** Limits come from this account's server. File size is a per-upload constraint, not a cumulative meter. */
export function PersonalResources({ data }: { data: ResourceUsageData }) {
  const { t } = useTranslation('settings')
  const mobile = useMobileShell()
  const pricing = useResourcePricing()
  const order = mobile ? phone : desktop
  const rows = data.items.filter((row) => row.key !== 'file_bytes').sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
  const group = data.group_limits
  const file = data.items.find((row) => row.key === 'file_bytes')
  const title = t('usage.resources.title')
  const section = useRef<HTMLElement>(null)
  // The phone's account page is long: arriving from a capacity warning has to land on the limits.
  useEffect(() => { if (takeLimitsReveal()) section.current?.scrollIntoView?.({ block: 'start' }) }, [])
  return (
    <section ref={section} className="gg-resource-usage" aria-label={title} data-testid="resource-usage">
      <div className="gg-resource-pair">
        <SectionLabel>{title}</SectionLabel>
        {pricing && <span className="gg-resource-note"><a className="gg-resource-action" target="_blank" rel="noreferrer" href={pricing}>{t('usage.resources.compare')}</a></span>}
      </div>
      <div className="gg-resource-grid" data-phone={mobile || undefined}>
        {rows.map((row) => <Cell key={row.key} row={row} upgrade={pricing ? data.upgrade : null} />)}
      </div>
      <p className="gg-resource-foot">
        {group?.group_members != null && group.group_agents != null && group.group_bots != null &&
          t('usage.resources.groupNote', { members: group.group_members, agents: group.group_agents, bots: group.group_bots })}
        {file && <span data-resource={file.key}>
          {file.limit === null ? t('usage.resources.noFileLimit') : t('usage.resources.fileNote', { amount: usageBytes(file.limit) })}
        </span>}
      </p>
    </section>
  )
}
