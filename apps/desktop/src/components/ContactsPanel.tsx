import { useContactsPanelReads } from './contacts/useContactsPanelReads'
import { myAgents, peopleContacts } from './contacts/contactSelectors'
import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { UI_EVENTS } from '../lib/uiEvents'
import { displayName, sortContactsPinnedFirst, sortGroupChatsPinnedFirst } from '../lib/contactsListSort'
// @@@ui-ruler 通讯录只消费原语:列/列头 → Pane/PaneHeader、行 → ListRow、图标钮 → IconButton。几何一律来自 tokens.css 的那把尺子。
import { Pane, PaneHeader } from './ui/Pane'
import { useContactsStore } from '../store/contactsContext'
import { useChatStore, useStoreValueBy } from '../store/chatContext'
import { useAuth } from '../store/auth'
import { NewFriendsPanel } from './NewFriendsPanel'
import { AddFriendSearch } from './AddFriendSearch'
import { ContactsHeaderActions } from './contacts/AddContactMenu'
import { CreateGroupChatSheet } from './CreateGroupChatModal'
import { ContactsSectionNav } from './contacts/ContactsDeviceSections'
import { useContactsSections, type ContactsSection } from './contacts/contactsSections'
import { ContactsSectionPane } from './contacts/ContactsSectionPane'
import { useDesktopContactSearch } from './contacts/ContactsSearchPane'
import type { ContactsRowHandlers } from './contacts/ContactRows'
import { ContactsSelectionBar } from './contacts/ContactsSelectionBar'
import { GroupChatDetailPane } from './contacts/GroupChatDetailPane'
import { sortGroupsByActivity } from './contacts/groupRowFacts'
import { useToast } from './toastContext'
import { hasProfile, type ContactGroupChat, type ContactUser } from '@gugu/core/shared/types/contacts'
import { isCloudAgentMarked } from '@gugu/core/shared/enums/agentTypeModels'
import { chatService } from '../lib/chat'
import { AUTOMATION_TEST_IDS } from '../lib/automationDom'
import type { QrScanRoute } from '../lib/qrScanRoute'
import { AgentContactProfileCard, PersonContactProfileCard } from './contacts/ContactProfileCard'
import type { ContactRowMenuActions } from './contacts/ContactRowActions'
import { GroupInviteJoinModal } from './contacts/GroupInvite'
import { useTranslation } from 'react-i18next'
import { messageForUser } from '../lib/userFacingError'
import { confirmOwnedAgentArchive } from '../lib/archiveOwnedAgent'
import { isOwnedAgent } from '../lib/ownedAgentConversation'
import { confirmConversationAction, confirmDelete } from '../lib/confirmDanger'
import { ct, profileBodyClass } from './contacts/contactsPanelStyles'
interface ContactsPanelProps {
  externalContactId?: string
  scanSeed?: { route: QrScanRoute; token: number } | null
  onSwitchToChat?: (target: ContactUser) => void
  onOpenGroupChat?: (group: ContactGroupChat) => void
  /** 开共享 Session Composer 创建草稿(#2549/#2558);缺省 = 拿不到 composer → 入口不渲染。 */
  onOpenAgentCreateDraft?: () => void
}
/** 右边大区域:一个分组铺开,还是「新的请求」/「添加联系人」那一页。 */
type RightPane = 'section' | 'new_friends' | 'add_friend'

// 桌面左栏:新的请求 + 分组(一行一个,❌ 折叠展开)。点分组 → 右边大区域铺开这一组(ContactsSectionPane)。
function ContactsThreeSectionSidebar({
  searchField, pendingCount, sections, selectedSectionKey, onSelectSection, selectionMode, newFriendsActive,
  onEnterSelectionMode, onFinishSelectionMode, onSelectNewFriends, onSelectAddFriend,
}: {
  /** 搜索框(结果铺在右边大区域,见 ContactsSearchPane)。 */
  searchField: ReactNode
  pendingCount: number
  sections: ContactsSection[]
  selectedSectionKey: string | null
  onSelectSection: (key: string) => void
  selectionMode: boolean
  newFriendsActive?: boolean
  onEnterSelectionMode: () => void
  onFinishSelectionMode: () => void
  onSelectNewFriends: () => void
  onSelectAddFriend: (mode: 'contact' | 'group', seed?: string) => void
}) {
  return (
    // @@@ui-ruler 导航列 = Pane nav:列宽 --nav-col-w、底色 --sidebar、右分隔线全由原语给,
    // 与会话列表同宽同色 —— 切 tab 时分隔线不再左右跳。
    <Pane paneRole="nav">
      {/* @@@4322-selection-dock 标题不再在多选态换成计数 —— 桌面的计数与批量动作在右侧内容区底部的浮条里
          （ContactsSelectionBar，见 contacts/ContactsSelectionBar.tsx）；头部只留稳定标题与模式进出，切模式时不再抖一下。
          添加联系人走独立的 add_friend 路由（@@@add-friend-unify），不是「新的请求」。 */}
      <PaneHeader
        title={ct('panel.title')}
        actions={
          <ContactsHeaderActions
            selectionMode={selectionMode}
            labels={{ selectModeDone: ct('panel.selectModeDone'), selectMode: ct('panel.selectMode') }}
            onFinishSelectionMode={onFinishSelectionMode}
            onEnterSelectionMode={onEnterSelectionMode}
            onSelectAddFriend={onSelectAddFriend}
          />
        }
      />
      {searchField}
      <div className="flex-1 overflow-y-auto !px-2 !pb-3">
        {/* 新的请求 — @@@1944 目的地统一走 onSelectNewFriends（rightPane 单一真相源）;请求视图只在详情列渲一次。 */}
        <ContactsSectionNav sections={sections} selectedKey={selectedSectionKey} onSelect={onSelectSection}
          requests={{ count: pendingCount, active: !!newFriendsActive, disabled: selectionMode, onSelect: onSelectNewFriends }} />
      </div>
    </Pane>
  )
}

/**
 * 桌面详情列的外壳。原来四个分支各写一遍 `<main style>` + 一条 50px 空 header 条
 * （截图里 y≈77 那条只有线、上面什么都没有的横杠）。现在统一成 Pane detail + PaneHeader：
 * 列头写这是什么资料（名字只在卡片上写一次），与会话头同高同线，切 tab 时标题基线不跳。
 */
function CpaneShell({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <Pane paneRole="detail">
      <PaneHeader divider title={title} />
      <div className={profileBodyClass}>
        <div className="w-full max-w-[480px]">{children}</div>
      </div>
    </Pane>
  )
}

// memo: the panel stays mounted behind the other tabs; a tab switch must not re-render it (@@@shell-tab-store).
export const ContactsPanel = memo(function ContactsPanel({
  externalContactId,
  scanSeed,
  onSwitchToChat,
  onOpenGroupChat,
  onOpenAgentCreateDraft
}: ContactsPanelProps) {
  useTranslation('contacts')
  const {
    contacts,
    groupChats,
    pendingRequestCount,
    removeOwnedAgent,
    removeContact,
  } = useContactsStore()
  const { user } = useAuth()
  const { toast } = useToast()
  const { pinChat, setChatNotificationLevel, leaveGroup } = useChatStore('pinChat', 'setChatNotificationLevel', 'leaveGroup')
  const chats = useStoreValueBy((store) => store.chats, (store) => store.chats.map((c) => [c.id, c.kind, c.peer_user_id, c.is_pinned, c.notification_level]))
  const { memberships, sharedGroupAgents } = useContactsPanelReads(groupChats)
  const [rightPane, setRightPane] = useState<RightPane>('section')
  const [query, setQuery] = useState('')
  const [selectedContactId, setSelectedContactId] = useState<string | null>(null)
  const [contactSelectionMode, setContactSelectionMode] = useState(false)
  const [selectedContactIds, setSelectedContactIds] = useState<Set<string>>(new Set())
  const [showGroupModal, setShowGroupModal] = useState(false) // #2118 — 空群组分区「创建群聊」CTA 开建群弹窗
  // @@@scan-seed (#537-A) - a contact scan routes the 咕咕号 into NewFriendsPanel's search; the token
  // forces a re-search even when the same code is scanned twice. Group scans use `query` directly.
  const [addFriendSeed, setAddFriendSeed] = useState<{ query: string; token: number } | null>(null)
  // #1169 (b): a scanned/pasted group invite QR opens this token-gated join-confirm modal.
  const [groupInviteJoin, setGroupInviteJoin] = useState<{ publicId: number; joinToken?: string; token: number } | null>(null)
  // @@@contacts-sidebar - selected group in the 3-section sidebar (cpane design)
  const [selectedSidebarGroupId, setSelectedSidebarGroupId] = useState<string | null>(null)

  const humanContacts = useMemo(() => peopleContacts(contacts), [contacts])
  const agentContacts = useMemo(() => myAgents(contacts, user?.id), [contacts, user?.id])
  // 桌面左栏点中的分组(设备 / 个人 / 群组);null = 第一组。
  const [selectedSectionKey, setSelectedSectionKey] = useState<string | null>(null)
  const getContactRemoveLabel = (contact: ContactUser) =>
    isOwnedAgent(contact, user?.id)
      ? ct('contextMenu.deleteAgent')
      : ct('contextMenu.deleteContact')

  // #886 — per-contact DM lookup helpers for pin/notif toggle labels.
  // Returns the existing DM chat for a contact from the loaded chats list, if any.
  const findDm = useCallback(
    (contactId: string) =>
      chats.find(
        (c) => c.kind === 'dm' && c.peer_user_id === contactId
      ),
    [chats]
  )

  // Resolves (or lazily creates) the DM chat ID for a contact.
  const resolveDmId = useCallback(
    async (contact: ContactUser): Promise<string> => {
      const existing = findDm(contact.id)
      if (existing) return existing.id
      return chatService.getOrCreateDM(user!.id, contact.id)
    },
    [findDm, user]
  )

  // Maps each contact id → isPinned / notifMuted derived from the loaded chats list.
  const contactPinned = useMemo(
    () => new Map(contacts.map((c) => [c.id, findDm(c.id)?.is_pinned ?? false])),
    [contacts, findDm]
  )
  const contactNotifMuted = useMemo(
    () => new Map(contacts.map((c) => [c.id, (findDm(c.id)?.notification_level ?? 'all') === 'none'])),
    [contacts, findDm]
  )

  const handleContactPin = useCallback(
    async (contact: ContactUser) => {
      const chatId = await resolveDmId(contact)
      const currentlyPinned = findDm(contact.id)?.is_pinned ?? false
      await pinChat(chatId, !currentlyPinned)
    },
    [resolveDmId, findDm, pinChat]
  )

  const handleContactToggleNotif = useCallback(
    async (contact: ContactUser) => {
      const chatId = await resolveDmId(contact)
      const currentlyMuted = (findDm(contact.id)?.notification_level ?? 'all') === 'none'
      await setChatNotificationLevel(chatId, currentlyMuted ? 'all' : 'none')
    },
    [resolveDmId, findDm, setChatNotificationLevel]
  )

  // #1694 — 群行右键菜单状态/动作（群本身即 chat，g.id 即 chatId，无需 resolveDmId）。
  const groupPinned = useMemo(
    () => new Map(groupChats.map((g) => [g.id, chats.find((c) => c.id === g.id)?.is_pinned ?? false])),
    [groupChats, chats]
  )
  // #1694-followup — notif 状态与 pin 同源:从 chats(chat store，setChatNotificationLevel 即时更新)读，
  // 不用 g.is_muted(groupChats contacts-store 快照，mute 后不刷新 → label stale + toggle 方向反)。
  const groupNotifMuted = useMemo(
    () => new Map(groupChats.map((g) => [g.id, (chats.find((c) => c.id === g.id)?.notification_level ?? 'all') === 'none'])),
    [groupChats, chats]
  )
  // #2598 置顶前置走 contactsListSort(与移动端同一条链路),在分组之前排一次:分组页、agent 家族、搜索读同一个次序。
  const sections = useContactsSections(
    useMemo(() => sortContactsPinnedFirst(agentContacts, (c) => contactPinned.get(c.id) ?? false), [agentContacts, contactPinned]),
    useMemo(() => sortContactsPinnedFirst(humanContacts, (c) => contactPinned.get(c.id) ?? false), [humanContacts, contactPinned]),
    useMemo(() => sortGroupsByActivity(groupChats, chats, groupPinned), [groupChats, chats, groupPinned]),
    user?.id,
  )
  const handleGroupPin = useCallback(
    async (g: ContactGroupChat) => {
      const currentlyPinned = chats.find((c) => c.id === g.id)?.is_pinned ?? false
      await pinChat(g.id, !currentlyPinned)
    },
    [chats, pinChat]
  )
  const handleGroupToggleNotif = useCallback(
    async (g: ContactGroupChat) => {
      // 从 chats live 读当前静音态(对齐 handleContactToggleNotif)，g.is_muted 是快照会 stale。
      const currentlyMuted = (chats.find((c) => c.id === g.id)?.notification_level ?? 'all') === 'none'
      await setChatNotificationLevel(g.id, currentlyMuted ? 'all' : 'none')
    },
    [chats, setChatNotificationLevel]
  )
  // 成员退出群聊（leaveGroup 删自己 chat_members 行）;群主没有这一项,解散只在群设置页。确认走对话动作表那一份
  // (confirmConversationAction),与聊天列表同一个确认框。#1694-followup:成功/失败都 toast,别静默吞(fail-loud)。
  const handleGroupLeave = useCallback(
    async (g: ContactGroupChat) => {
      if (!(await confirmConversationAction('leave-group', 'group', g.name ?? ''))) return
      try {
        await leaveGroup(g.id)
        toast(ct('toast.leftGroup'), 'success')
      } catch (error) {
        toast(ct('toast.leaveFailed'), 'error', messageForUser(error))
      }
    },
    [leaveGroup, toast]
  )

  useEffect(() => {
    if (!externalContactId) return
    const contact = contacts.find((item) => item.id === externalContactId)
      ?? sharedGroupAgents.find((item) => item.id === externalContactId)
    if (!contact) return
    setRightPane('section')
    setSelectedContactId(contact.id)
    // 桌面:左栏切到它所在的分组(右边铺开那一组,资料在抽屉里)。
    setSelectedSectionKey(sections.find((s) => s.agents.some((c) => c.id === contact.id) || s.people.some((c) => c.id === contact.id))?.key ?? null)
  }, [contacts, externalContactId, sharedGroupAgents, sections])

  useEffect(() => {
    if (selectedContactIds.size === 0) return
    const liveIds = new Set(contacts.map((contact) => contact.id))
    setSelectedContactIds((current) => {
      const next = new Set([...current].filter((id) => liveIds.has(id)))
      return next.size === current.size ? current : next
    })
  }, [contacts, selectedContactIds.size])

  const closeDetail = useCallback(() => { setSelectedContactId(null); setSelectedSidebarGroupId(null) }, [])
  const finishContactSelectionMode = useCallback(() => {
    setContactSelectionMode(false)
    setSelectedContactIds(new Set())
  }, [])
  const selectNewFriends = useCallback(() => {
    setQuery('')
    closeDetail()
    finishContactSelectionMode()
    setRightPane('new_friends')
  }, [closeDetail, finishContactSelectionMode])

  // @@@scan-seed (#537) - a QR decoded by the chat-list "+" scan (MainLayout owns the camera + tab
  useEffect(() => {
    if (!scanSeed) return
    const { route } = scanSeed
    if (route.nav === 'new_requests') return selectNewFriends()
    closeDetail()
    if (route.nav === 'group_join') {
      // #1169 (b): a scanned/pasted group invite QR → token-gated join-confirm modal (bypasses the
      // removed 群号 search box). The route carries the unguessable join_token from the QR payload.
      setGroupInviteJoin({ publicId: route.publicId, joinToken: route.joinToken, token: Date.now() })
    } else {
      // @@@add-friend-unify 扫码得到一个人的咕咕号 = 加人意图 → 直达 add_friend 搜索面板并 seed 查询，
      // 而非「新的请求」收件箱（后者是收发申请，与扫码加人不同意图）。
      setRightPane('add_friend')
      setAddFriendSeed({ query: route.query, token: Date.now() })
    }
  }, [scanSeed, selectNewFriends, closeDetail])

  // ── three-section sidebar derived state ────────────────────────────────────
  const selectedSidebarContact = useMemo(
    () => contacts.find((c) => c.id === selectedContactId)
      ?? [...sharedGroupAgents, ...sections.flatMap((s) => s.people)].find((c) => c.id === selectedContactId)
      ?? null,
    [contacts, selectedContactId, sharedGroupAgents, sections]
  )
  const selectedSidebarGroup = useMemo(
    () => groupChats.find((g) => g.id === selectedSidebarGroupId) ?? null,
    [groupChats, selectedSidebarGroupId]
  )

  // @@@cpane-modals — modal state for the desktop cpane action buttons
  const [addFriendMode, setAddFriendMode] = useState<'contact' | 'group'>('contact')

  const toggleContactSelection = (contact: ContactUser) => {
    if (contact.type === 'agent' && (!hasProfile(contact) || isCloudAgentMarked(contact))) return
    setSelectedContactIds((current) => {
      const next = new Set(current)
      if (next.has(contact.id)) next.delete(contact.id)
      else next.add(contact.id)
      return next
    })
  }

  // 进多选留在原处:开着的详情、选中的分组都不动;只有从「新的请求」/ 加人页进来时回到分组(那两页没有可勾的人)。
  const enterContactSelectionMode = () => {
    setRightPane('section')
    setContactSelectionMode(true)
    setSelectedContactIds(new Set())
  }

  const handleRemoveContact = async (contact: ContactUser) => {
    const owned = isOwnedAgent(contact, user?.id)
    if (!owned && !(await confirmConversationAction('remove-contact', 'dm', displayName(contact)))) return
    try {
      const archived = owned ? await confirmOwnedAgentArchive(contact.id, displayName(contact), removeOwnedAgent) : 'toast.deletedContact'
      if (!archived) return
      if (!owned) await removeContact(contact.id)
      toast(ct(archived), 'success')
    } catch (error) {
      toast(
        owned ? ct('toast.deleteAgentFailed') : ct('toast.deleteContactFailed'),
        'error', messageForUser(error)
      )
    }
  }

  const groupModal = <CreateGroupChatSheet open={showGroupModal} initialSelectedIds={[...selectedContactIds]} onClose={() => setShowGroupModal(false)}
    onCreated={() => {
      setShowGroupModal(false)
      finishContactSelectionMode()
    }} />
  const groupInviteJoinModal = groupInviteJoin ? (
    <GroupInviteJoinModal key={groupInviteJoin.token} publicId={groupInviteJoin.publicId}
      joinToken={groupInviteJoin.joinToken} onClose={() => setGroupInviteJoin(null)} />
  ) : null

  // 桌面搜索:框在左栏,结果铺在右边;点开一条 = 切到它所在的分组、选中它(开抽屉)。多选建群时点人 = 勾选。
  const search = useDesktopContactSearch({
    query, onQuery: setQuery, sections, people: humanContacts, agents: agentContacts, groups: groupChats,
    pick: contactSelectionMode ? { ids: selectedContactIds, can: (c) => c.type !== 'agent' || c.owner_user_id === user?.id, onToggle: toggleContactSelection } : undefined,
    onOpenContact: (c, key) => {
      setSelectedSectionKey(key); setSelectedContactId(c.id); setSelectedSidebarGroupId(null); setRightPane('section')
    },
    onOpenGroup: (g, key) => { setSelectedSectionKey(key); setSelectedContactId(null); setSelectedSidebarGroupId(g.id); setRightPane('section') },
    onSearchEveryone: (text) => { setQuery(''); setAddFriendMode('contact'); setRightPane('add_friend'); setAddFriendSeed({ query: text, token: Date.now() }) },
  })

  const rowHandlers: ContactsRowHandlers = {
    currentUserId: user?.id, selectedContactId, selectedGroupId: selectedSidebarGroupId,
    selectionMode: contactSelectionMode, selectedContactIds,
    onSelectContact: (c) => {
      if (contactSelectionMode && c.owner_user_id === user?.id) return toggleContactSelection(c)
      setSelectedContactId(c.id)
      setSelectedSidebarGroupId(null)
      setRightPane('section')
    },
    onToggleContact: toggleContactSelection,
    onSelectGroup: (g) => {
      setContactSelectionMode(false)
      setSelectedContactIds(new Set())
      setSelectedSidebarGroupId(g.id)
      setSelectedContactId(null)
      setRightPane('section')
    },
    onStartChat: onSwitchToChat, onPin: handleContactPin,
    onToggleNotif: handleContactToggleNotif, onRemove: handleRemoveContact,
    contactPinned, contactNotifMuted, getContactRemoveLabel,
    onGroupPin: handleGroupPin, onGroupToggleNotif: handleGroupToggleNotif, onGroupLeave: handleGroupLeave,
    groupPinned, groupNotifMuted,
  }
  const selectAddFriendDesktop = (mode: 'contact' | 'group', seed?: string) => {
    setAddFriendMode(mode)
    setContactSelectionMode(false)
    setSelectedContactIds(new Set())
    setRightPane('add_friend')
    setSelectedContactId(null)
    setSelectedSidebarGroupId(null)
    // @@@add-friend-unify 点按钮进加人搜索必须开在空态：清掉上一次扫码残留的 seed，
    // 否则会用旧扫码号预填搜索（seed effect 按 token 只触发一次，但新挂载会重读旧 token）。
    setAddFriendSeed(seed ? { query: seed, token: Date.now() } : null)
  }
  // @@@1944 详情抽屉的唯一路由：选中实体 → 详情视图。
  const contactDetail = (() => {
    if (selectedSidebarGroup) {
      return (
        <GroupChatDetailPane group={selectedSidebarGroup} onOpenGroupChat={onOpenGroupChat} />
      )
    }
    if (selectedSidebarContact) {
      const owned = isOwnedAgent(selectedSidebarContact, user?.id)
      if (selectedSidebarContact.type === 'agent') {
        const commonGroup = memberships.first(selectedSidebarContact.id)
        return (
          <CpaneShell
            title={ct('profile.agentProfile')}
          >
            {/* 设计稿 cpane = 仅头像/名称/状态 + 动作卡片；旧 AgentDetail 的可见性/运行/共同群等
                不在设计稿 cpane 中（移到 Agent 设置 modal）→ 不再 stack。 */}
            <AgentContactProfileCard
              contact={selectedSidebarContact}
              onSwitchToChat={owned && onSwitchToChat ? () => onSwitchToChat(selectedSidebarContact) : undefined}
              onDetails={owned ? () => window.dispatchEvent(new CustomEvent(UI_EVENTS.openAgentDetails, { detail: { agentUserId: selectedSidebarContact.id } })) : undefined}
              onDelete={owned ? () => handleRemoveContact(selectedSidebarContact) : undefined}
              onOpenGroup={!owned && commonGroup && onOpenGroupChat ? () => onOpenGroupChat(commonGroup) : undefined}
            />
          </CpaneShell>
        )
      }
      // human contact — 设计稿人物 cpane = 仅头像/名称 + 发消息卡片；旧 HumanDetail 不在设计稿 → 不 stack。
      return (
        <CpaneShell title={ct('profile.personProfile')}>
          <PersonContactProfileCard
            contact={selectedSidebarContact}
            onSwitchToChat={onSwitchToChat ? () => onSwitchToChat(selectedSidebarContact) : undefined}
          />
        </CpaneShell>
      )
    }
    return null
  })()
  const section = sections.find((s) => s.key === selectedSectionKey) ?? sections[0]!
  const cpaneRight = search.pane ? search.pane
    : rightPane === 'add_friend' ? <AddFriendSearch seed={addFriendSeed} autoFocus showHeader mode={addFriendMode} />
    : rightPane === 'new_friends' ? <NewFriendsPanel onOpenGroupChat={onOpenGroupChat} />
      : <ContactsSectionPane section={section} rows={rowHandlers} detail={contactDetail} onCloseDetail={closeDetail} onCreateAgent={onOpenAgentCreateDraft} onCreateGroup={() => setShowGroupModal(true)} onAddContact={() => selectAddFriendDesktop('contact')} />

  return (
    <div className="flex h-full min-w-0 flex-1 overflow-hidden">
      <ContactsThreeSectionSidebar
        searchField={search.field}
        pendingCount={pendingRequestCount}
        sections={sections}
        selectedSectionKey={search.pane ? null : section.key}
        onSelectSection={(key) => { setQuery(''); setRightPane('section'); setSelectedSectionKey(key); closeDetail() }}
        selectionMode={contactSelectionMode}
        newFriendsActive={!search.pane && rightPane === 'new_friends'}
        onEnterSelectionMode={enterContactSelectionMode}
        onFinishSelectionMode={finishContactSelectionMode}
        onSelectNewFriends={selectNewFriends}
        onSelectAddFriend={selectAddFriendDesktop}
      />
      <ContactsSelectionBar open={contactSelectionMode} contacts={contacts} selectedIds={selectedContactIds} ownerId={user?.id} archive={removeOwnedAgent}
        onSelectionChange={(left) => left.size ? setSelectedContactIds(left) : finishContactSelectionMode()} onCreateGroupFromSelection={() => setShowGroupModal(true)}>
        {cpaneRight}
      </ContactsSelectionBar>
      {groupModal}
      {groupInviteJoinModal}
    </div>
  )
})
