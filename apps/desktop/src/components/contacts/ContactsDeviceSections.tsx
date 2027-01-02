import type { ReactNode } from 'react'
import { ListRow } from '../ui/ListRow'
import { SectionLabel } from '../ui/SectionLabel'
import { SegmentedTabs } from '../ui/SegmentedTabs'
import { useState } from 'react'
import { Monitor, Plug, Server, User, UserPlus, Users, type IconComponent } from '@/lib/icons'
import { Chip } from '../ui/Chip'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import type { ContactsSection } from './contactsSections'
import { sidebarCountClass } from '../../session/renderer/features/sidebar/sidebar-primitives'
import { ct, rowKeyActivate } from './contactsPanelStyles'
import { cn } from '@/lib/cn'

export type DirectoryFilter = 'all' | 'people' | 'groups' | 'agents'

export function DirectoryTabs({ value, onChange }: { value: DirectoryFilter; onChange: (next: DirectoryFilter) => void }) {
  return <div className="overflow-x-auto py-2 [&_[role=tab]]:flex-1 [&_[role=tab]]:justify-center [&_[role=tab]]:whitespace-nowrap [&_[role=tab]]:px-1">
    <SegmentedTabs<DirectoryFilter> ariaLabel={ct('panel.title')} value={value} onChange={onChange} items={[
      { value: 'all', label: ct('panel.directoryAll'), testId: 'directory-all' },
      { value: 'people', label: ct('panel.directoryFriends'), testId: 'directory-people' },
      { value: 'groups', label: ct('common.groups'), testId: 'directory-groups' },
      { value: 'agents', label: ct('sectionPane.agents'), testId: 'directory-agents' },
    ]} />
  </div>
}

const REQUESTS = 'new-requests'
const iconOf = (section: ContactsSection) =>
  section.kind === 'people' || section.kind === 'organization' ? User : section.kind === 'groups' ? Users
    : section.scope === 'local' ? Monitor : section.scope === 'external' ? Plug : Server
const navIcon = (Icon: IconComponent) => <span className="grid h-[var(--avatar-sm)] w-[var(--avatar-sm)] shrink-0 place-items-center text-[var(--muted-fg)]"><Icon size={18} /></span>

/** 一个分组一行:裸图标、名字、右端计数(还不知道就不写)。 */
export function ContactsSectionRow({ section, selected, onSelect, mobile = false, className, trailing }: {
  section: ContactsSection
  selected: boolean
  onSelect: (key: string) => void
  mobile?: boolean
  className?: string
  /** The phone's push mark (›): there the row opens a page of its own; the desktop selects in place and has none. */
  trailing?: ReactNode
}) {
  const Icon = iconOf(section)
  const select = () => onSelect(section.key)
  return (
    <ListRow
      className={className}
      role="button"
      tabIndex={0}
      variant="nav"
      mobile={mobile}
      data-testid="contacts-section-nav"
      data-section-key={section.key}
      selected={selected}
      leading={navIcon(Icon)}
      title={section.title}
      meta={<>
        {/* A device that is offline says so beside its count (白石 12-17); online says nothing. */}
        {section.offline ? <span className={cn(sidebarCountClass, 'mr-2 text-[var(--muted-fg)]')}>{ct('panel.deviceOffline')}</span> : null}
        <span className={cn(sidebarCountClass, 'text-[var(--faint-fg)]')}>{section.count}</span>
      </>}
      trailing={trailing}
      onClick={select}
      onKeyDown={rowKeyActivate(select)}
    />
  )
}

/** 左栏整列只有一种行:导航胶囊、裸图标、右端计数 —— 「新的请求」与各分组同形(选中 / 悬停 / 禁用都来自 .gg-row)。 */
export function ContactsSectionNav({ sections, selectedKey, onSelect, requests }: {
  sections: ContactsSection[]
  selectedKey: string | null
  onSelect: (key: string) => void
  requests: { count: number; active: boolean; disabled: boolean; onSelect: () => void }
}) {
  const [filter, setFilter] = useState<DirectoryFilter>('all')
  const showDevices = filter === 'all' || filter === 'agents'
  const sectionRow = (section: ContactsSection, className?: string) => (
    <ContactsSectionRow key={section.key} section={section} className={className}
      selected={!requests.active && section.key === selectedKey} onSelect={onSelect} />
  )
  const devices = sections.filter((section) => section.kind === 'device')
  const rest = sections.filter(section => section.kind !== 'device' && (filter === 'all' || (filter === 'groups' ? section.kind === 'groups' : filter === 'people' && section.kind !== 'groups')))
  const selectFilter = (next: DirectoryFilter) => {
    setFilter(next)
    const target = next === 'agents' ? devices[0] : sections.find(section => section.kind === next)
    if (target) onSelect(target.key)
  }
  return [
    <DirectoryTabs key="filters" value={filter} onChange={selectFilter} />,
    (filter === 'all' || filter === 'people') && <ListRow
      key={REQUESTS}
      role="button"
      tabIndex={requests.disabled ? -1 : 0}
      aria-disabled={requests.disabled || undefined}
      variant="nav"
      data-testid={AUTOMATION_TEST_IDS.contactsNewFriendsNav}
      selected={requests.active}
      leading={navIcon(UserPlus)}
      title={ct('panel.newRequests')}
      meta={requests.count > 0 ? <Chip tone="accent" shape="count">{requests.count}</Chip> : null}
      onClick={requests.onSelect}
      onKeyDown={rowKeyActivate(requests.onSelect)}
    />,
    showDevices && <SectionLabel key="devices-label" className="!mt-4">{ct('sectionPane.agents')}</SectionLabel>,
    ...(showDevices ? devices : []).map((section) => sectionRow(section)),
    ...rest.map((section, index) => sectionRow(section, index === 0 ? '!mt-4' : undefined)),
  ]
}
