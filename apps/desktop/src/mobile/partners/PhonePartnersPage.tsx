import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
import { chatKey, personKey } from '@/lib/contactGrouping'
import { CategoryActions, CategoryHeading } from '@/components/contacts/ContactCategoryActions'
import { CategoryContents } from '@/components/contacts/CategoryContents'
import { DirectoryLetters } from '@/components/contacts/DirectoryLetters'
import { PartnerEntry } from './PartnerEntry'
import { useSharedGroupAgents } from '@/store/sharedGroupAgents'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { AddFriendSearch } from '@/components/AddFriendSearch'
import { Avatar } from '@/components/Avatar'
import { NewFriendsPanel } from '@/components/NewFriendsPanel'
import { ContactDetail, PaneBackButton } from '@/components/contacts/ContactDetail'
import { ContactsGroupSectionState, ContactsSectionState } from '@/components/contacts/ContactsSectionState'
import { AgentFamilies } from '@/components/contacts/AgentFamilies'
import { buildAgentForest, useAgentParents } from '@/components/contacts/contactsAgentTree'
import { ContactsSectionRow } from '@/components/contacts/ContactsDeviceSections'
import { useStableHandler } from '@/hooks/useStableHandler'
import { useReadContacts } from '@/hooks/useReadContacts'
import { useDirectoryWithAliases } from '@/hooks/useDirectoryAliases'
import { GroupInviteJoinModal } from '@/components/contacts/GroupInvite'
import { rowKeyActivate } from '@/components/contacts/contactsPanelStyles'
import { Button } from '@/components/ui/Button'
import { Chip } from '@/components/ui/Chip'
import { ListRow } from '@/components/ui/ListRow'
import { Pane, PaneHeader } from '@/components/ui/Pane'
import { SectionLabel } from '@/components/ui/SectionLabel'
import { displayName } from '@/lib/contactsListSort'
import { ChevronRight, Search, UserPlus } from '@/lib/icons'
import type { QrScanRoute } from '@/lib/qrScanRoute'
import { RETAINED_SURFACE_HIDDEN_STYLE } from '@/lib/retainedSurface'
import { navigateMobile } from '@/mobile/navigateMobile'
import type { AuthUser } from '@/store/auth'
import { useContactsStore, type ContactsContextValue } from '@/store/contactsContext'
import { usePartnerDirectory } from './usePartnerDirectory'
import { PullToRefresh } from '../PullToRefresh'
import './partners.css'
import { ReadFailed } from '@/components/ui/ReadFailed'
import { useChatStore } from '@/store/chatContext'

/** 推在「伙伴」首页上的一页:整屏、没有底栏,返回一步回到下面那一页。 */
type PartnersPage =
  | { kind: 'requests' }
  | { kind: 'add'; seed: { query: string; token: number } | null }
  | { kind: 'friend'; contactId: string }
  | { kind: 'device' | 'category'; key: string }

/** 入口行:44 高、20 图标、16 字、计数、尾部 ›。 */
// The phone's mark for a row that pushes a page of its own (NavRow, a device row).
const pushMark = <ChevronRight size={16} aria-hidden className="gg-partners-navrow-chevron" />

function NavRow({ icon, label, badge, testId, onClick }: { icon: ReactNode; label: string; badge?: number; testId?: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="option" className="gg-partners-navrow" data-testid={testId} onClick={onClick}>
      <span className="gg-partners-navrow-icon">{icon}</span>
      <span className="gg-partners-navrow-label">{label}</span>
      {badge ? <Chip tone="danger" shape="count">{badge > 99 ? '99+' : badge}</Chip> : null}
      {pushMark}
    </Button>
  )
}

function RoomRow({ room, open }: { room: ContactGroupChat; open?: (room: ContactGroupChat) => void }) {
  const title = groupDisplayName(room)
  return <PartnerEntry member={chatKey(room.id)} testId="phone-partners-group" title={title} open={() => open?.(room)}
    avatar={<Avatar name={title} avatarUrl={room.avatar_url} variant="group" seed={room.id} size={32} />} />
}

type NoticeProps = Pick<ContactsContextValue, 'contactsStatus' | 'groupChatsStatus'> & { contactsEmpty: boolean; roomsEmpty: boolean }

/** Contacts and groups both unread is one thing said in the middle of the page, one tap reading both. */
const unread = ({ contactsStatus, groupChatsStatus, contactsEmpty, roomsEmpty }: NoticeProps) => {
  const contacts = contactsEmpty && contactsStatus === 'error'
  const groups = roomsEmpty && groupChatsStatus === 'error'
  return { both: contacts && groups, contacts: contacts && !groups, groups: groups && !contacts }
}

/** Above the lists: what stands where the contacts would be. */
function directoryNotices({ contactsEmpty, roomsEmpty, contactsStatus, groupChatsStatus, refreshContacts, refreshChats, emptyLabel, bothUnread, contactsUnread }: NoticeProps & {
  refreshContacts: () => Promise<void>
  refreshChats: () => Promise<void>
  emptyLabel: string
  bothUnread: string
  contactsUnread: string
}) {
  const failed = unread({ contactsEmpty, roomsEmpty, contactsStatus, groupChatsStatus })
  if (failed.both) return <ReadFailed kind="page" message={bothUnread} onRetry={() => Promise.all([refreshContacts(), refreshChats()])} />
  return (
    <>
    {contactsEmpty && contactsStatus !== 'ready' ? (
      <div className="gg-partners-status" data-testid="phone-partners-contacts-status">
        <ContactsSectionState status={contactsStatus} isEmpty failed={contactsUnread} onRetry={() => refreshContacts()} align="start" />
      </div>
    ) : null}
    {roomsEmpty && groupChatsStatus === 'loading' && contactsStatus === 'ready' ? (
      <div className="gg-partners-status" data-testid="phone-partners-groups-status">
        <ContactsGroupSectionState isEmpty />
      </div>
    ) : null}
    {contactsEmpty && roomsEmpty && contactsStatus === 'ready' && groupChatsStatus === 'ready' ? (
      <div className="gg-partners-status" data-testid="phone-partners-empty">
        <ContactsSectionState status="ready" isEmpty emptyLabel={emptyLabel} />
      </div>
    ) : null}
    </>
  )
}

function PersonRow({ person, testId, open }: { person: ContactUser; testId: string; open: (id: string) => void }) {
  const select = () => open(person.id)
  return <ListRow mobile role="button" tabIndex={0} data-testid={testId}
    leading={<Avatar name={displayName(person)} avatarUrl={person.avatar} seed={person.id} size={32} isAgent={false} />}
    title={displayName(person)} onClick={select} onKeyDown={rowKeyActivate(select)} />
}

export function PhonePartnersPage({
  user,
  active,
  externalContact,
  scanSeed,
  onPushedChange,
  onSwitchToChat,
  onOpenGroupChat,
}: {
  user: AuthUser
  /** 「伙伴」这一格此刻在屏上(切走 = 回到首页)。 */
  active: boolean
  externalContact?: { id: string }
  scanSeed?: { route: QrScanRoute; token: number } | null
  onPushedChange: (pushed: boolean) => void
  onSwitchToChat?: (target: ContactUser) => void
  onOpenGroupChat?: (group: ContactGroupChat) => void
}) {
  const { t } = useTranslation('main')
  const { t: ct } = useTranslation('contacts')
  const { contacts, contactsStatus, refreshContacts, groupChats, groupChatsStatus, pendingRequestCount, setAgentDesiredStatus } = useContactsStore()
  useReadContacts(active)
  const [stack, setStack] = useState<PartnersPage[]>([])
  const [groupInviteJoin, setGroupInviteJoin] = useState<{ publicId: number; joinToken?: string; token: number } | null>(null)
  const top = stack.at(-1) ?? null
  // An agent of someone else's opened from a group (externalContact) is found in my groups' rosters, read while its page is open.
  const sharedGroupAgents = useSharedGroupAgents(active && top?.kind === 'friend')

  const push = useCallback((page: PartnersPage) => navigateMobile(() => setStack((current) => [...current, page]), 'push'), [])
  const pop = useCallback(() => navigateMobile(() => setStack((current) => current.slice(0, -1)), 'pop'), [])

  useEffect(() => { onPushedChange(stack.length > 0) }, [stack.length, onPushedChange])
  // 常驻在横滑分页器里:切走这一格就回到首页(#6730)。
  useEffect(() => { if (!active) setStack([]) }, [active])
  useEffect(() => {
    if (!externalContact) return
    setStack([{ kind: 'friend', contactId: externalContact.id }])
  }, [externalContact])
  // 扫码:一个人的咕咕号 → 添加联系人并带上它;群邀请 → 入群确认(同 ContactsPanel @@@scan-seed)。
  useEffect(() => {
    if (!scanSeed) return
    const { route } = scanSeed
    if (route.nav === 'group_join') setGroupInviteJoin({ publicId: route.publicId, joinToken: route.joinToken, token: Date.now() })
    else if (route.nav === 'new_requests') setStack([{ kind: 'requests' }])
    else setStack([{ kind: 'add', seed: { query: route.query, token: Date.now() } }])
  }, [scanSeed])

  const { refreshChats } = useChatStore('refreshChats')
  const { friends, devices, rest, categories, pinned, pinnedChats } = usePartnerDirectory(active, contacts, groupChats, user.id)
  const contactsEmpty = friends.length === 0 && devices.every(({ agents }) => agents.length === 0)
  const roomsEmpty = rest.length === 0 && devices.every(({ groups }) => groups.length === 0)
  const parents = useAgentParents()
  const sectionTitle = (label: string, count: number) => t('partners.section', { label, count })
  const members = useDirectoryWithAliases()

  const openAgent = useStableHandler((agent: ContactUser) => push({ kind: 'friend', contactId: agent.id }))
  const agentRows = (agents: ContactUser[]) => (
    <div className="gg-partners-families">
      <AgentFamilies forest={buildAgentForest(agents, parents)} selectedId={null} onSelect={openAgent} phoneOwnerId={user.id} allowNesting={false} />
    </div>
  )
  const openDevice = useCallback((key: string) => push({ kind: 'device', key }), [push])

  const openCategory = (key: string) => push({ kind: 'category', key })
  const person = (friend: ContactUser) => <PartnerEntry key={friend.id} member={personKey(friend.id)}
    title={displayName(friend)} testId="phone-partners-friend" open={() => push({ kind: 'friend', contactId: friend.id })}
    avatar={<Avatar name={displayName(friend)} avatarUrl={friend.avatar} seed={friend.id} size={32} isAgent={false} />} />
  const chat = (room: ContactGroupChat) => <RoomRow key={room.id} room={room} open={onOpenGroupChat} />

  // A device whose page is open and that leaves the list (its last agent and group gone) takes its page with it.
  useEffect(() => {
    if (top?.kind === 'device' && !devices.some((item) => item.key === top.key)) pop()
    if (top?.kind === 'category' && !categories.some((item) => item.key === top.key)) pop()
  }, [top, devices, categories, pop])

  const pushed = (() => {
    if (!top) return null
    switch (top.kind) {
      case 'requests':
        return <NewFriendsPanel onOpenGroupChat={onOpenGroupChat} onBack={pop} />
      case 'add':
        return <AddFriendSearch seed={top.seed} autoFocus showHeader phoneDirectory onBack={pop} />
      case 'friend': {
        const contact = contacts.find((item) => item.id === top.contactId) ?? [...sharedGroupAgents, ...members.people].find((item) => item.id === top.contactId) ?? null
        return (
          <ContactDetail
            contact={contact}
            groupChats={groupChats}
            onBack={pop}
            onSwitchToChat={onSwitchToChat}
            onOpenGroupChat={onOpenGroupChat}
            onSetAgentDesiredStatus={setAgentDesiredStatus}
          />
        )
      }
      case 'category': {
        const section = categories.find(item => item.key === top.key)
        if (!section?.category) return null
        return <Pane paneRole="nav" mobile className="gg-partners" data-testid="phone-category-page">
          <PaneHeader mobile data-phone-header-row="" title={section.title}
            leading={<PaneBackButton onBack={pop} label={ct('common.back')} phonePage />}
            actions={<CategoryActions key={section.key} category={section.category} mobile />} />
          <div className="gg-partners-scroll" data-phone-nav-clearance="">
            <div className="gg-partners-list"><CategoryContents section={section} agents={agentRows(section.agents)} person={person} chat={chat} mobile /></div>
          </div>
        </Pane>
      }
      case 'device': {
        // One device: its agents in families as on the desktop (AgentFamilies, sub-agents folded), then its groups.
        const section = devices.find((item) => item.key === top.key)
        return (
          <Pane paneRole="nav" mobile className="gg-partners" data-testid="phone-partners-device-page">
            <PaneHeader mobile data-phone-header-row="" title={section?.title ?? ''} leading={<PaneBackButton onBack={pop} label={ct('common.back')} phonePage />} />
            <div className="gg-partners-scroll" data-phone-nav-clearance="">
              {section ? (
                <div className="gg-partners-list">
                  {agentRows(section.agents)}
                  {section.groups.length ? <SectionLabel>{sectionTitle(ct('common.groups'), section.groups.length)}</SectionLabel> : null}
                  {section.groups.map(room => <RoomRow key={room.id} room={room} open={onOpenGroupChat} />)}
                </div>
              ) : null}
            </div>
          </Pane>
        )
      }
    }
  })()

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden" data-testid="phone-partners">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" style={top ? RETAINED_SURFACE_HIDDEN_STYLE : undefined}>
        <Pane paneRole="nav" mobile className="gg-partners" data-phone-root-list="contacts">
          <PaneHeader mobile titleLevel="page" title={t('shell.partnersMobile')} />
          <div className="gg-partners-scroll" data-phone-nav-clearance="" data-directory-scroll="">
            <PullToRefresh />
            <div className="gg-partners-navrows">
              <NavRow icon={<UserPlus size={20} />} label={ct('panel.newRequests')} badge={pendingRequestCount} testId="phone-partners-requests" onClick={() => push({ kind: 'requests' })} />
              <NavRow icon={<Search size={20} />} label={ct('panel.addContact')} testId="phone-partners-add" onClick={() => push({ kind: 'add', seed: null })} />
            </div>
            <div className="gg-partners-list">
              {directoryNotices({ contactsEmpty, roomsEmpty, contactsStatus, groupChatsStatus, refreshContacts, refreshChats, emptyLabel: ct('panel.noContacts'), bothUnread: ct('panel.contactsAndGroupsUnread'), contactsUnread: ct('panel.contactsUnread') })}
              {devices.length ? <SectionLabel>{ct('panel.devicesHeading')}</SectionLabel> : null}
              {devices.map(section => <ContactsSectionRow key={section.key} section={section} mobile selected={false} onSelect={openDevice} trailing={pushMark} />)}
              <CategoryHeading active={active} onCreated={openCategory} />
              {categories.map(section => <ContactsSectionRow key={section.key} section={section} mobile selected={false} onSelect={openCategory} trailing={pushMark} />)}
              {members.notice}
              {members.section && members.people.length ? <SectionLabel>{sectionTitle(members.section.title, members.people.length)}</SectionLabel> : null}
              {members.people.map((person) => <PersonRow key={person.id} person={person} testId="phone-partners-member" open={(id) => push({ kind: 'friend', contactId: id })} />)}
              {friends.length ? <SectionLabel>{sectionTitle(ct('common.person'), friends.length)}</SectionLabel> : null}
              <DirectoryLetters mobile items={friends} name={displayName} render={person} pinned={row => pinned.has(row.id)} />
              {rest.length ? <SectionLabel>{sectionTitle(ct('common.groups'), rest.length)}</SectionLabel> : null}
              <DirectoryLetters mobile items={rest} name={groupDisplayName} render={chat} pinned={row => pinnedChats.has(row.id)} />
              {unread({ contactsEmpty, roomsEmpty, contactsStatus, groupChatsStatus }).groups ? (
                <div className="gg-partners-status" data-testid="phone-partners-groups-status"><ContactsGroupSectionState isEmpty /></div>
              ) : null}
            </div>
          </div>
        </Pane>
      </div>
      {top && <div className="gg-partner-page" data-partner-page={top.kind}>{pushed}</div>}
      {groupInviteJoin ? (
        <GroupInviteJoinModal key={groupInviteJoin.token} publicId={groupInviteJoin.publicId} joinToken={groupInviteJoin.joinToken} onClose={() => setGroupInviteJoin(null)} />
      ) : null}
    </div>
  )
}
