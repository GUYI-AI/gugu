import { useSharedGroupAgents } from '@/store/sharedGroupAgents'
import { ReadGroupBots } from '@/components/chat/useGroupBots'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContactGroupChat, ContactUser } from '@gugu/core/shared/types/contacts'
import { AddFriendSearch } from '@/components/AddFriendSearch'
import { Avatar } from '@/components/Avatar'
import { NewFriendsPanel } from '@/components/NewFriendsPanel'
import { ContactDetail } from '@/components/contacts/ContactDetail'
import { ContactsGroupSectionState, ContactsSectionState } from '@/components/contacts/ContactsSectionState'
import { AgentContactRow } from '@/components/contacts/AgentContactRow'
import { AgentFamilies } from '@/components/contacts/AgentFamilies'
import { buildAgentForest, useAgentParents } from '@/components/contacts/contactsAgentTree'
import { ContactsSectionRow } from '@/components/contacts/ContactsDeviceSections'
import { ModalBack } from '@/components/ui/ModalClose'
import { useStableHandler } from '@/hooks/useStableHandler'
import { useAgentRowActions } from '@/hooks/useAgentRowActions'
import { useReadContacts } from '@/hooks/useReadContacts'
import { useReadShownProfiles } from '@/hooks/useReadShownProfiles'
import { peopleContacts } from '@/components/contacts/contactSelectors'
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
import { partnerGroupAgents } from './partnersModel'
import './partners.css'

/** 推在「伙伴」首页上的一页:整屏、没有底栏,返回一步回到下面那一页。 */
type PartnersPage =
  | { kind: 'requests' }
  | { kind: 'add'; seed: { query: string; token: number } | null }
  | { kind: 'friend'; contactId: string }
  | { kind: 'device'; key: string }

/** 入口行:ContactsPanel NavButton 的手机几何(44 高、20 图标、16 字、计数、尾部 ›)。 */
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
  const enter = () => open?.(room)
  const title = room.alias || room.name
  return (
    <ListRow mobile role="button" tabIndex={0} data-testid="phone-partners-group"
      leading={<Avatar name={title} avatarUrl={room.avatar_url} variant="group" seed={room.id} size={32} />}
      title={title} onClick={enter} onKeyDown={rowKeyActivate(enter)} />
  )
}

function directoryNotices({ contactsEmpty, roomsEmpty, contactsStatus, groupChatsStatus, refreshContacts, emptyLabel }: Pick<
  ContactsContextValue, 'contactsStatus' | 'groupChatsStatus' | 'refreshContacts'
> & { contactsEmpty: boolean; roomsEmpty: boolean; emptyLabel: string }) {
  return (
    <>
    {contactsEmpty && contactsStatus !== 'ready' ? (
      <div className="gg-partners-status" data-testid="phone-partners-contacts-status">
        <ContactsSectionState status={contactsStatus} isEmpty onRetry={() => { void refreshContacts() }} align="start" />
      </div>
    ) : null}
    {roomsEmpty && groupChatsStatus !== 'ready' && (contactsStatus === 'ready' || groupChatsStatus === 'error') ? (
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
  const { contacts, contactsStatus, refreshContacts, groupChats, groupChatsStatus, pendingRequestCount, sentRequests, sendRequest, setAgentPublic, setAgentDesiredStatus } = useContactsStore()
  useReadContacts(active)
  const sharedGroupAgents = useSharedGroupAgents(active)
  const [stack, setStack] = useState<PartnersPage[]>([])
  const [requestingAgentId, setRequestingAgentId] = useState<string | null>(null)
  const [groupInviteJoin, setGroupInviteJoin] = useState<{ publicId: number; joinToken?: string; token: number } | null>(null)
  const top = stack.at(-1) ?? null

  const push = useCallback((page: PartnersPage) => navigateMobile(() => setStack((current) => [...current, page]), 'push'), [])
  const pop = useCallback(() => navigateMobile(() => setStack((current) => current.slice(0, -1)), 'pop'), [])

  useEffect(() => { onPushedChange(stack.length > 0) }, [stack.length, onPushedChange])
  // 常驻在横滑分页器里:切走这一格就回到首页(同 ContactsPanel #6730)。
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

  const { friends, devices, rest } = usePartnerDirectory(active, contacts, groupChats, user.id)
  const groupAgents = useMemo(() => partnerGroupAgents(contacts, sharedGroupAgents, user.id), [contacts, sharedGroupAgents, user.id])
  const contactsEmpty = friends.length === 0 && groupAgents.length === 0 && devices.every(({ agents }) => agents.length === 0)
  const roomsEmpty = rest.length === 0 && devices.every(({ groups }) => groups.length === 0)
  const parents = useAgentParents()
  const sectionTitle = (label: string, count: number) => t('partners.section', { label, count })
  // This page lives in the pager behind the other tabs: it opens when its tab is the one shown (@@@profile-read-on-show).
  const shownAgentIds = useMemo(() => (active ? groupAgents.map((agent) => agent.id) : []), [active, groupAgents])
  useReadShownProfiles(shownAgentIds)
  const sentRequestIds = useMemo(() => new Set(sentRequests.map((request) => request.receiver_id)), [sentRequests])
  const humanContacts = useMemo(() => peopleContacts(contacts), [contacts])
  const requestAgent = useCallback(async (agent: ContactUser) => {
    if (requestingAgentId) return
    setRequestingAgentId(agent.id)
    try {
      await sendRequest(agent.id)
    } finally {
      setRequestingAgentId(null)
    }
  }, [requestingAgentId, sendRequest])

  const groupAgentActions = useAgentRowActions({ onSelect: (agent) => push({ kind: 'friend', contactId: agent.id }) })
  const openAgent = useStableHandler((agent: ContactUser) => push({ kind: 'friend', contactId: agent.id }))
  const noAgentMenu = useStableHandler(() => undefined)
  const openDevice = useCallback((key: string) => push({ kind: 'device', key }), [push])

  // A device whose page is open and that leaves the list (its last agent and group gone) takes its page with it.
  useEffect(() => {
    if (top?.kind === 'device' && !devices.some((item) => item.key === top.key)) pop()
  }, [top, devices, pop])

  const pushed = (() => {
    if (!top) return null
    switch (top.kind) {
      case 'requests':
        return <NewFriendsPanel onOpenGroupChat={onOpenGroupChat} onBack={pop} />
      case 'add':
        return <AddFriendSearch seed={top.seed} autoFocus showHeader phoneDirectory onBack={pop} />
      case 'friend': {
        const contact = contacts.find((item) => item.id === top.contactId) ?? sharedGroupAgents.find((item) => item.id === top.contactId) ?? null
        return (
          <ContactDetail
            contact={contact}
            humanContacts={humanContacts}
            sentRequestIds={sentRequestIds}
            requestingAgentId={requestingAgentId}
            groupChats={groupChats}
            mobile
            phoneDirectory
            onBack={pop}
            onSwitchToChat={onSwitchToChat}
            onOpenGroupChat={onOpenGroupChat}
            onRequestAgent={requestAgent}
            onSetAgentPublic={setAgentPublic}
            onSetAgentDesiredStatus={setAgentDesiredStatus}
          />
        )
      }
      case 'device': {
        // One device: its agents in families as on the desktop (AgentFamilies, sub-agents folded), then its groups.
        const section = devices.find((item) => item.key === top.key)
        return (
          <Pane paneRole="nav" mobile className="gg-partners" data-testid="phone-partners-device-page">
            <PaneHeader mobile titleLevel="page" title={section?.title ?? ''} leading={<ModalBack onBack={pop} label={ct('common.back')} />} />
            <div className="gg-partners-scroll" data-phone-nav-clearance="">
              {section ? (
                <div className="gg-partners-list">
                  <div className="gg-partners-families">
                    <AgentFamilies forest={buildAgentForest(section.agents, parents)} selectedId={null} onSelect={openAgent} menuFor={noAgentMenu} />
                  </div>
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
          <div className="gg-partners-scroll" data-phone-nav-clearance="">
            <div className="gg-partners-navrows">
              <NavRow icon={<UserPlus size={20} />} label={ct('panel.newRequests')} badge={pendingRequestCount} testId="phone-partners-requests" onClick={() => push({ kind: 'requests' })} />
              <NavRow icon={<Search size={20} />} label={ct('panel.addContact')} testId="phone-partners-add" onClick={() => push({ kind: 'add', seed: null })} />
            </div>
            <div className="gg-partners-list">
              {directoryNotices({ contactsEmpty, roomsEmpty, contactsStatus, groupChatsStatus, refreshContacts, emptyLabel: ct('panel.noContacts') })}
              {devices.length ? <SectionLabel>{ct('panel.devicesHeading')}</SectionLabel> : null}
              {devices.map(section => <ContactsSectionRow key={section.key} section={section} mobile selected={false} onSelect={openDevice} trailing={pushMark} />)}
              {friends.length ? <SectionLabel>{sectionTitle(ct('common.person'), friends.length)}</SectionLabel> : null}
              {friends.map((friend) => {
                const open = () => push({ kind: 'friend', contactId: friend.id })
                return (
                  <ListRow key={friend.id} mobile role="button" tabIndex={0} data-testid="phone-partners-friend"
                    leading={<Avatar name={displayName(friend)} avatarUrl={friend.avatar} seed={friend.id} size={32} />}
                    title={displayName(friend)} onClick={open} onKeyDown={rowKeyActivate(open)} />
                )
              })}
              {rest.length ? <SectionLabel>{sectionTitle(ct('common.groups'), rest.length)}</SectionLabel> : null}
              {rest.map(room => <RoomRow key={room.id} room={room} open={onOpenGroupChat} />)}
              {groupAgents.length ? <SectionLabel>{t('partners.groupAgents', { count: groupAgents.length })}</SectionLabel> : null}
              {/* gugu-dev#2745 A bot met in a group says when it last came: its group's bot list is read while this shows. */}
              {groupAgents.length ? groupChats.map((group) => <ReadGroupBots key={group.id} chatId={group.id} />) : null}
              {groupAgents.map(agent => (
                <AgentContactRow key={agent.id} contact={agent} mobile avatarSize={32} selected={false} testId="phone-partners-group-agent" actions={groupAgentActions} />
              ))}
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
