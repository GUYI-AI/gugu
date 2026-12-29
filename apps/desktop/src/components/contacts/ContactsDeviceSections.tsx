import type { ReactNode } from 'react'
import { ListRow } from '../ui/ListRow'
import { SectionLabel } from '../ui/SectionLabel'
import { CategoryHeading } from './ContactCategoryActions'
import { Tag, Monitor, Plug, Server, User, UserPlus, Users, type IconComponent } from '@/lib/icons'
import { Chip } from '../ui/Chip'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import type { ContactsSection } from './contactsSections'
import { sidebarCountClass } from '../../session/renderer/features/sidebar/sidebar-primitives'
import { ct, rowKeyActivate } from './contactsPanelStyles'
import { cn } from '@/lib/cn'

// 通讯录的分组行(分组本身见 contactsSections):一行一个、带计数,❌ 折叠展开。桌面左栏点一下,右边大区域铺开这一组
// (ContactsSectionPane);手机「伙伴」页每台设备、每个自定义分组同样一行,点一下推入对应页面(PhonePartnersPage)。

const REQUESTS = 'new-requests'
const iconOf = (section: ContactsSection) =>
  section.kind === 'category' ? Tag : section.kind === 'people' || section.kind === 'organization' ? User : section.kind === 'groups' ? Users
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
  // 设备一组带一行小标题;人 / 群紧随其后只隔一段留白(页标题已是「联系人」,❌ 再写一遍)。计数退到 --faint-fg,不和名字抢。
  const sectionRow = (section: ContactsSection, className?: string) => (
    <ContactsSectionRow key={section.key} section={section} className={className}
      selected={!requests.active && section.key === selectedKey} onSelect={onSelect} />
  )
  const devices = sections.filter((section) => section.kind === 'device')
  const rest = sections.filter((section) => section.kind !== 'device' && section.kind !== 'category')
  const categories = sections.filter((section) => section.kind === 'category')
  return [
    <ListRow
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
    <SectionLabel key="devices-label" className="!mt-4">{ct('panel.devicesHeading')}</SectionLabel>,
    ...devices.map((section) => sectionRow(section)),
    ...rest.map((section, index) => sectionRow(section, index === 0 ? '!mt-4' : undefined)),
    <CategoryHeading key="category-heading" onCreated={onSelect} />,
    ...categories.map((section) => sectionRow(section)),
  ]
}
