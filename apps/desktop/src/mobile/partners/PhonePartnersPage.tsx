import { groupDisplayName } from '@gugu/core/shared/ui/chatModels'
import { DirectoryLetters } from '@/components/contacts/DirectoryLetters'
import { useSharedGroupAgents } from '@/store/sharedGroupAgents'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { AddFriendSearch } from '@/components/AddFriendSearch'
import { Avatar } from '@/components/Avatar'
import { NewFriendsPanel } from '@/components/NewFriendsPanel'
import { ContactDetail } from '@/components/contacts/ContactDetail'
import { ContactsGroupSectionState, ContactsSectionState } from '@/components/contacts/ContactsSectionState'
import { AgentFamilies } from '@/components/contacts/AgentFamilies'
import { buildAgentForest, useAgentParents } from '@/components/contacts/contactsAgentTree'
import type { ContactsSection } from '@/components/contacts/contactsSections'
import { ContactsSectionRow } from '@/components/contacts/ContactsDeviceSections'
import { useStableHandler } from '@/hooks/useStableHandler'
import { useReadContacts } from '@/hooks/useReadContacts'
import { useDirectoryWithAliases } from '@/hooks/useDirectoryAliases'
import { GroupInviteJoinModal } from '@/components/contacts/GroupInvite'
import { rowKeyActivate } from '@/components/contacts/contactsPanelStyles'
import { Button } from '@/components/ui/Button'
import { Collapse } from '@/components/ui/Collapse'
import { Chip } from '@/components/ui/Chip'
import { ListRow } from '@/components/ui/ListRow'
import { Pane, PaneHeader } from '@/components/ui/Pane'
import { IconButton } from '@/components/ui/IconButton'
import { displayName } from '@/lib/contactsListSort'
import { SearchGlyph } from '@renderer/lib/ui/search-glyph'
import { UserPlus } from '@/lib/icons'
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

/** 推在「通讯录」首页上的一页:整屏、没有底栏,返回一步回到下面那一页。 */
type PartnersPage =
  | { kind: 'requests' }
  | { kind: 'add'; seed: { query: string; token: number } | null }
  | { kind: 'friend'; contactId: string }

function DirectorySection({ title, name, count, children }: { title: string; name: string; count: number; children: ReactNode }) {
  const [expanded, setExpanded] = useState(true)
  return <section className="gg-directory-section">
    <h2>
      <Button variant="ghost" size="option" className="gg-directory-heading" aria-expanded={expanded}
        data-testid={`phone-directory-${name}`} onClick={() => setExpanded(value => !value)}>
        <span className="min-w-0 truncate">{title}</span>
        <span className="ms-auto shrink-0 text-[length:var(--phone-label)] font-normal tabular-nums text-[var(--muted-fg)]">{count}</span>
      </Button>
    </h2>
    <Collapse open={expanded} onOpenChange={setExpanded}>{children}</Collapse>
  </section>
}

const noAgentMenu = () => undefined

function DirectoryDevice({ section, parents, onSelect }: {
  section: ContactsSection
  parents: ReturnType<typeof useAgentParents>
  onSelect: (agent: ContactUser) => void
}) {
  // 首次展开才挂载该设备的智能体。之后保留子树，收起时仍可播放折叠动画。
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const loaded = expanded !== null
  const forest = useMemo(() => loaded ? buildAgentForest(section.agents, parents) : [], [loaded, section.agents, parents])
  return <div className="gg-directory-device">
    <ContactsSectionRow section={section} mobile selected={false} expanded={!!expanded} onSelect={() => setExpanded(value => !value)} />
    <Collapse open={!!expanded} onOpenChange={setExpanded}>
      {loaded && <div className="gg-partners-families">
        <AgentFamilies flush forest={forest} avatarSize={24} selectedId={null} onSelect={onSelect} menuFor={noAgentMenu} />
      </div>}
    </Collapse>
  </div>
}

function RoomRow({ room, open }: { room: ContactGroupChat; open?: (room: ContactGroupChat) => void }) {
  const title = groupDisplayName(room)
  return <ListRow mobile role="button" tabIndex={0} data-testid="phone-partners-group" title={title} onClick={() => open?.(room)} onKeyDown={rowKeyActivate(() => open?.(room))}
    leading={<Avatar name={title} avatarUrl={room.avatar_url} variant="group" seed={room.id} size={32} />} />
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
  /** 「通讯录」这一格此刻在屏上(切走 = 回到首页)。 */
  active: boolean
  externalContact?: { id: string }
  scanSeed?: { route: QrScanRoute; token: number } | null
  onPushedChange: (pushed: boolean) => void
  onSwitchToChat?: (target: ContactUser) => void
  onOpenGroupChat?: (group: ContactGroupChat) => void
}) {
  const { t: common } = useTranslation('common')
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
  const { friends, devices, rest, pinned, pinnedChats } = usePartnerDirectory(active, contacts, groupChats, user.id)
  const parents = useAgentParents()
  const members = useDirectoryWithAliases()

  const openAgent = useStableHandler((agent: ContactUser) => push({ kind: 'friend', contactId: agent.id }))
  const person = (friend: ContactUser) => <PersonRow key={friend.id} person={friend} testId="phone-partners-friend"
    open={id => push({ kind: 'friend', contactId: id })} />
  const chat = (room: ContactGroupChat) => <RoomRow key={room.id} room={room} open={onOpenGroupChat} />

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
    }
  })()

  const notices = {
    contactsStatus, groupChatsStatus,
    contactsEmpty: !friends.length && !members.people.length && !devices.length,
    roomsEmpty: !rest.length,
  }
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden" data-testid="phone-partners">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" style={top ? RETAINED_SURFACE_HIDDEN_STYLE : undefined}>
        <Pane paneRole="nav" mobile className="gg-partners" data-phone-root-list="contacts">
          <PaneHeader mobile title={<h1 className="gg-directory-title ps-2">{ct('panel.title')}</h1>} actions={<>
            <IconButton className="relative" aria-label={ct('panel.newRequests')}
              data-testid="phone-partners-requests" onClick={() => push({ kind: 'requests' })}>
              <UserPlus size={20} />
              {pendingRequestCount > 0 && <span className="absolute end-0 top-0"><Chip tone="danger" shape="count">{pendingRequestCount > 99 ? '99+' : pendingRequestCount}</Chip></span>}
            </IconButton>
            <IconButton className="gg-phone-nav-search" aria-label={common('menu.search')}
              data-testid="phone-partners-add" onClick={() => push({ kind: 'add', seed: null })}><SearchGlyph /></IconButton>
          </>} />
          <div className="gg-partners-scroll" data-phone-nav-clearance="" data-directory-scroll="">
            <PullToRefresh />
            <div className="gg-partners-list">
              {directoryNotices({ ...notices, refreshContacts, refreshChats, emptyLabel: ct('panel.noContacts'), bothUnread: ct('panel.contactsAndGroupsUnread'), contactsUnread: ct('panel.contactsUnread') })}
              {devices.length > 0 && <DirectorySection name="agents" title={ct('sectionPane.agents')} count={devices.reduce((total, device) => total + device.agents.length, 0)}>
                {devices.map(section => <DirectoryDevice key={section.key} section={section} parents={parents} onSelect={openAgent} />)}
              </DirectorySection>}
              {members.notice}
              {members.section && members.people.length > 0 && <DirectorySection name="members" title={members.section.title} count={members.people.length}>
                {members.people.map(person => <PersonRow key={person.id} person={person} testId="phone-partners-member" open={id => push({ kind: 'friend', contactId: id })} />)}
              </DirectorySection>}
              {friends.length > 0 && <DirectorySection name="friends" title={ct('panel.directoryFriends')} count={friends.length}>
                <DirectoryLetters mobile items={friends} name={displayName} render={person} pinned={row => pinned.has(row.id)} />
              </DirectorySection>}
              {rest.length > 0 && <DirectorySection name="groups" title={ct('common.groups')} count={rest.length}>
                <DirectoryLetters mobile items={rest} name={groupDisplayName} render={chat} pinned={row => pinnedChats.has(row.id)} />
              </DirectorySection>}
              {unread(notices).groups && <div className="gg-partners-status" data-testid="phone-partners-groups-status"><ContactsGroupSectionState isEmpty /></div>}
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
