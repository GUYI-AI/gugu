import { useInteractionPolicy } from '@/lib/interactionPolicy'
import { rankPickMatches } from '@/lib/pick/rankMatches'
import { edition } from '@gugu/edition/renderer'
import { useShownAgentName } from '@/hooks/useShownAgentName'
// @@@5856 成员面板 —— 产品预期见 product spec「成员与响应档位」。
//
// 群和话题**共用这一个面板**:话题的名单可以比来源窄,但读法一模一样 —— 名单就是这条 chat 自己的
// chat_members,所以这里只认 chatId,不认它是从哪儿长出来的。
//
// spec 逐条落在哪:
//   · 「按人 / Agent 分两段」→ 下面两个 <Section>,段内限高可滚(长列表自动出全局细滚动条)。#2178 ③④
//   · 「每个 agent 一行显示引擎、模型、跑在哪,以及响应档位」→ AgentRow。
//
// 数据与 fail-loud(❌ 不写死、❌ 不编占位值):
//   · 名单由宿主的 groupRoster 读模型提供(hooks/useRoomCollab):已有快照先画,权威刷新不清空字段。
//   · 引擎:agent presence 的 agent_type(@@@agent-engine,各界面同一个来源;这一行订着 presence,别人的 agent 也读得到)。presence 还没到 ⇒ 那一格空着。
//   · 模型:agent presence 的 model_name(#3938,宿主按模型清单的叫法上报,别人的 agent 也读得到)。模型/设备取不到 ⇒ **那一格不渲染**,让「空」看得出是空。
//     ❌ 不拿「未知引擎」「默认模型」这类占位值糊上去 —— 空得看得出是空,才知道是数据缺了。
//   · 在线态复用 agent presence 这份现成真值(useAgentDisplayStatuses → Avatar 角标),#2178 ②。
//     **人这一段没有在线态**:产品里压根没有「某个人在不在线」的真值(聊天列表、通讯录的绿点都只画 agent),
//     所以这一格不显 —— ❌ 不拿 desired_status 这类 agent 字段冒充人的在线。
import { ArchivedAgentLabel } from './ArchivedAgentLabel'
import { GroupAddMenu, TopicAddButton } from './GroupAddMenu'
import { TopicNameEdit } from './TopicNameEdit'
import { Button } from '../ui/Button'
import { Hint } from '../ui/Tooltip'
import { SectionLabel } from '../ui/SectionLabel'
import { GrowingList } from '@gugu/session-ui/react/growing-list'
import { ListRowContent } from '../ui/ListRow'
import { SearchField } from '../ui/SearchField'
import { HeaderSearch } from '../ui/HeaderSearch'
import { useMobileShell } from '../../hooks/useMobileShell'
import type { MemberProfileChatTarget } from '../MemberProfileCard'
import type { ActiveMemberProfile, MemberProfileHandle } from '../memberProfileModels'
import { Popover } from '../ui/Popover'
import { useOrganizationRoom } from './useOrganizationRoom'
import type { OrganizationRoom } from '@gugu/edition-api/contract/renderer'
import { useGroupMemberPanelControls } from './GroupMemberPanelControls'
import { groupRoleRevision, useGroupChatSettings, type GroupChatSettingsState } from './useGroupChatSettings'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useWorkspace } from '../../lib/workspace/workspace'
import type { ReactNode } from 'react'
import type { TFunction } from 'i18next'
import { GroupCapacity } from './GroupCapacity'
import { useTranslation } from 'react-i18next'
import { agentLocationText, resolveAgentLocation } from '../../lib/agentRunningStatusModels'
import type {
  AgentDisplayStatus,
  ChatItem,
  GroupAgentItem,
  GroupCollabSnapshot,
  GroupMemberItem,
  GroupMemberRole,
  ListenMode,
} from '@gugu/core/shared/types/chat'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import { getAgentTypeLabel } from '@gugu/core/shared/enums/agentTypeModels'
import { Avatar } from '../Avatar'
import { AgentOwnerLabel } from '../AgentOwnerLabel'
import { groupAgentDisplayStatus } from '../../lib/groupAgentStatus'
import type { Identity } from '../../lib/displayIdentity'
import { useAgentDisplayStatuses } from '../../hooks/useAgentDisplayStatus'
import { useReadShownProfiles } from '../../hooks/useReadShownProfiles'
import { useAgentEngineTypes, useAgentModelNames } from '../../hooks/useAgentModelName'
import { useShownAgentStatus } from './useAgentsOnCloudComputer'
import { useAuth } from '../../store/auth'
import { useChatStore } from '../../store/chatContext'
import { useDevicesStore } from '../../store/devicesContext'
import { agentOwnerDisplayName, toAgentProfile } from '../memberProfileModels'
import { shownAs } from '../../lib/contactDisplayName'
import { useContactAliases } from '../../hooks/useContactAliases'
import type { UnifiedMember } from './groupMemberModels'
import { useUnifiedMembers } from './useUnifiedMembers'
import { useListenModeEditControls } from './useListenModeEditControls'
import { ChevronRight } from '../../lib/icons'
import type { RoomCollabError } from '../../hooks/useRoomCollab'
import { AwaitingNetwork } from '../connection/LinkDown'
import { Unknown } from '../ui/Unknown'
import { Chip } from '../ui/Chip'
import { useGroupBotMap } from './useGroupBots'
import type { GroupBot } from '../../lib/groups/groupBots'
// gugu-dev#181「我的 agent」那一行的折叠箭头:放在计数后面,分区名留在和行、搜索、标题同一条左边线上。
const myAgentsChevronStyle = (open: boolean): React.CSSProperties => ({
  width: 14, height: 14, flexShrink: 0, marginInlineEnd: -3, transform: open ? 'rotate(90deg)' : undefined,
})

// @@@ui-ruler 其余结构性 style 一并提到模块作用域(同 ChatListPanel 的 *_STYLE 常量):
// 既避免每次渲染重建对象,也让 JSX 里不再残留内联几何块这条债务痕迹。
// 依赖 props/state 的那一档提成纯函数,保持同一条纪律。
// 档位是一行淡字(❌ 带框的胶囊:看着像按钮);说明在悬停浮层里。agent 的主人和群管理员点它翻档。
const listenModeToggleStyle = (editable: boolean): React.CSSProperties => ({
  padding: 0, minHeight: 0, height: 'auto', flexShrink: 0, fontWeight: 400,
  fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', color: 'var(--muted-fg)',
  cursor: editable ? 'pointer' : 'default',
})
// @@@panel-chrome 面板里分区只用留白分开,❌ 分隔线(面板外壳规则:线只留给分栏缝)。
// 分区标题一种(SectionLabel)、一层:人 / 我的 agent / 其他人的 agent 同级,计数在右端。
// 左边线一条:页头 26、搜索 26、分区容器 18 + 标签 8、行容器 18 + 行内距 8 —— 都落在 26,和详情首页同一条。
// ⋯ 坐在第一行右端(ListRow meta 槽),高度按行高收住,第二行的尾随值就能和分区计数对齐同一右边。
const MEMBER_ROW_ACTIONS_STYLE: React.CSSProperties = { display: 'flex', alignItems: 'center', height: 'var(--lh-body)' }
const MEMBER_LIST_SEARCH_STYLE: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, padding: 'var(--spacing-sm) 26px var(--spacing-xs)', flexShrink: 0 }
const SECTION_COUNT_STYLE: React.CSSProperties = { fontVariantNumeric: 'tabular-nums' }
const MEMBER_LIST_EMPTY_STYLE: React.CSSProperties = { padding: 'var(--spacing-2xl) var(--spacing-lg)', textAlign: 'center', fontSize: 'var(--font-body)', color: 'var(--muted-fg)' }
const MEMBER_ROW_ROLE_STYLE: React.CSSProperties = {
  fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', color: 'var(--muted-fg)', flexShrink: 0,
}
const MEMBER_LIST_ROWS_STYLE: React.CSSProperties = { padding: '0 18px' }
// 后面的分区与前一段之间:8px 留白。
const MEMBER_LIST_NEXT_SECTION_STYLE: React.CSSProperties = { ...MEMBER_LIST_ROWS_STYLE, paddingTop: 'var(--spacing-sm)' }
const MEMBER_LIST_PANEL_STYLE: React.CSSProperties = { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }
const MEMBER_LIST_TITLE_STYLE: React.CSSProperties = { fontSize: 'var(--font-title)', fontWeight: 600, color: 'var(--fg)' }
// 话题改名那一格:占满标题与右侧动作之间的余量。与本文件其余样式同形走常量 ——
// ❌ 不就地写内联样式块(check-ui-visual-spec 的那条棘轮是纯文本计数,连注释里的字面量都算)。
const TOPIC_NAME_EDIT_STYLE: React.CSSProperties = { flex: 1, minWidth: 0 }
const MEMBER_LIST_ERROR_STYLE: React.CSSProperties = { padding: 'var(--spacing-sm) var(--spacing-lg)', color: 'var(--danger-fg)', fontSize: 'var(--font-caption)' }
// 档位没改成的原因:写在那一行的档位钮下面。
const MEMBER_ROW_ERROR_STYLE: React.CSSProperties = { marginTop: 4, color: 'var(--danger-fg)', fontSize: 'var(--font-caption)' }
// Where the rows not mounted yet go (every mounted row is measured): a row is 48 px, an agent row
// with its meta line (owner, engine, model, device) 58.
const personRowEstimate = () => 48
const agentRowEstimate = () => 58
const MEMBER_LIST_SCROLL_STYLE: React.CSSProperties = { flex: 1, minHeight: 0, overflowY: 'auto' }

/**
 * 收听模式。@@@5856 档位收成两档之后,这里从「一排分段按钮」改成**一枚开关**:
 * 两个值的东西不需要两个按钮占一整行 —— 那条灰底三连在视觉上不协调。
 * 现在一行只留当前档位本身,点一下就翻到另一档。
 * 变更走 useListenModeEditControls 那条**现成**的 mutation(chat_members.listen_mode);
 * 既不是这个 agent 的主人、也不是群管理员的拿不到 editControls ⇒ 这里就是只读镜像,点不动。
 */
function ListenModeToggle({
  value,
  onChange,
  busy,
  bot,
}: {
  value: ListenMode
  onChange?: (mode: ListenMode) => void
  busy?: boolean
  /** A group bot says it as 收到什么 (gugu-dev#2745): 只收 @ 和回复 / 所有新消息. */
  bot?: boolean
}) {
  const { t } = useTranslation(['messaging', 'contacts'])
  const editable = !!onChange
  const next: ListenMode = value === 'passive' ? 'active' : 'passive'
  return (
    <Hint label={t(`group.memberList.listen.${value}Hint`)} side="top">
      <Button
        variant="ghost"
        size="sm"
        data-listen-mode-toggle={value}
        aria-pressed={value === 'active'}
        disabled={editable ? busy : undefined}
        // 群里整行可点(打开资料卡);档位钮自己的点击不能再冒泡成「打开资料卡」。
        onClick={editable ? (event) => { event.stopPropagation(); onChange?.(next) } : undefined}
        style={listenModeToggleStyle(editable)}
      >
        {bot ? t(value === 'passive' ? 'group.bots.listenPassive' : 'group.bots.listenActive')
          : t(value === 'passive' ? 'profile.listenModes.passive' : 'profile.listenModes.proactive', { ns: 'contacts' })}
      </Button>
    </Hint>
  )
}

/** The organization speaks of people: an Agent asks about its owner, and one without an owner about nobody. */
function OrganizationMark({ personId, agentId }: { personId: string | null | undefined; agentId?: string }) {
  const { MemberMark } = edition.directory
  return MemberMark && personId ? <MemberMark personId={personId} agentId={agentId} /> : null
}

function MemberRow({
  memberId,
  identity,
  isAgent,
  roleLabel,
  statusBadge,
  avatarSize = 'sm',
  metaCells,
  trailing,
  profile,
  actions,
  bot,
}: {
  memberId: string
  identity: Identity | undefined
  isAgent: boolean
  roleLabel: string | null
  avatarSize?: 'sm' | 36
  statusBadge?: AgentDisplayStatus
  metaCells?: ReactNode
  trailing?: ReactNode
  /** 这一行是资料卡的 Trigger(再点同一行就关;开着时行是选中色),群和话题都是。没有资料(名册里这个人的身份还没到)时为 null:普通行。 */
  profile?: { handle: MemberProfileHandle; payload: ActiveMemberProfile } | null
  actions?: ReactNode
  /** 「机器人」 by the name (gugu-dev#2745). */
  bot?: boolean
}) {
  // 名册里有这个 id、身份却没跟上来 —— 这是数据层该出而没出的值,照 GroupMemberAvatarRow 的做法喊出来,
  // ❌ 不静默补一个「未知用户」。
  const diagnostic = identity ? null : resolveOrLoud(undefined, `member list identity ${memberId}`)
  const aliases = useContactAliases()
  const shownName = shownAs(useShownAgentName({ name: identity?.display_name ?? diagnostic ?? '', createdAt: isAgent ? identity?.created_at ?? undefined : undefined }), aliases[memberId])
  const { t } = useTranslation('messaging')
  const mobileRoleBelow = useMobileShell() && !isAgent && Boolean(roleLabel)
  const role = roleLabel ? <span data-member-role={memberId} style={MEMBER_ROW_ROLE_STYLE}>{roleLabel}</span> : null
  const rowData = { 'data-member-row': memberId, 'data-member-kind': isAgent ? 'agent' : 'human' }
  const content = (
    <ListRowContent
      leading={<Avatar name={shownName} avatarUrl={identity?.avatar ?? null} seed={memberId} size={avatarSize} isAgent={isAgent} agentStatus={statusBadge} />}
      title={<span data-member-name={memberId}>{shownName}</span>}
      accessory={(
        <>
          {bot ? <Chip appearance="filled" data-member-bot-tag={memberId}>{t('message.botTag')}</Chip> : null}
          {bot ? null : <OrganizationMark personId={isAgent ? identity?.owner_user_id : memberId} agentId={isAgent ? memberId : undefined} />}
          <ArchivedAgentLabel status={statusBadge} />
          {!mobileRoleBelow && role}
        </>
      )}
      meta={actions ? <span style={MEMBER_ROW_ACTIONS_STYLE}>{actions}</span> : undefined}
      subtitle={mobileRoleBelow ? <>{role}{metaCells}</> : metaCells}
      trailing={trailing}
    />
  )
  // 这一行就是资料卡的 Trigger(开着时 Base UI 挂 data-popup-open,.gg-row 给它选中色);几何仍是 ListRow 那一套。
  return profile
    ? <Popover.Trigger handle={profile.handle} payload={profile.payload} nativeButton={false}
        render={<div {...rowData} className="gg-list-row gg-row group/member-row" />}>{content}</Popover.Trigger>
    : <div {...rowData} className="gg-list-row" data-static="">{content}</div>
}

function joinMeta(cells: ReactNode[]): ReactNode {
  const shown = cells.filter(Boolean)
  return shown.length ? shown.map((cell, index) => <span key={index} className="mr-2 text-[length:var(--font-caption)] last:mr-0">{index > 0 ? ' ' : ''}{cell}</span>) : undefined
}

export type MemberListPanelProps = {
  chatId: string
  /** 群和话题都用这一个面板;话题的成员名单可以比来源窄。 */
  chatKind: 'group' | 'topic'
  /** A topic's own row: its title's 「+」 is the topic's (TopicAddButton), where a group's draws its add menu. */
  topic?: ChatItem
  /** 页头归宿主画(群设置栈 / 👥 右栏各画各的);这里只给标题与标题旁的动作。 */
  head: (title: ReactNode, actions: ReactNode) => ReactNode
  /**
   * 名片显示的群或话题名。话题还用这份名字做就地改名。spec 把「名字可改」当成「建立只有一步」的**理由**
   * (「创建时要决定的每一项都能从上下文推出来,且都可以事后改」),所以改名入口不能缺 ——
   * 缺了之后,系统消息/附件开出来的那条永远叫「话题」,开两次就是两行同名。
   * 群不走这里:群名在设置抽屉里改(GroupMembersSection),❌ 不做第二个入口。
   */
  chatName?: string | null
  /** @@@6418 群:名册被这里改动(邀请/移出/改角色/审批)后通知外层重读它自己的那份快照。 */
  settingsState?: GroupChatSettingsState
  snapshot: GroupCollabSnapshot | null
  error?: RoomCollabError
  onReload: () => Promise<void>
  onOpenUserChat?: (target: MemberProfileChatTarget) => void
  onWhisper?: (target: MemberProfileChatTarget) => void
}

type MembersView = { query: string; myAgentsExpanded: boolean }
const MEMBERS_DEFAULT: MembersView = { query: '', myAgentsExpanded: true }

function RosterExport({ chatId, userId, members }: { chatId: string; userId?: string; members: ReturnType<typeof useUnifiedMembers> }) {
  const policy = useInteractionPolicy()
  const role = (members.find(row => row.id === userId && row.type === 'human')?.raw as GroupMemberItem | undefined)?.role
  if (!policy || policy.accountId !== userId || (role !== 'owner' && role !== 'admin')) return null
  return <Button size="sm" variant="ghost" onClick={() => policy.exportGroup(chatId)}>{policy.exportRoster}</Button>
}

export function MemberListPanel({ chatId, chatKind, topic, head, chatName, snapshot, settingsState, error, onReload: load, onOpenUserChat, onWhisper }: MemberListPanelProps) {
  const { t } = useTranslation('messaging')
  const { t: tContacts } = useTranslation('contacts')
  const { user } = useAuth()
  const { identitiesById: identities, profilesById } = useChatStore('identitiesById', 'profilesById')
  const { devices } = useDevicesStore()
  // The conversation owns the roster. Opening this drawer only requests a quiet refresh.
  useEffect(() => { void load() }, [load])

  const agents = useMemo<GroupAgentItem[]>(() => snapshot?.agents ?? [], [snapshot])
  const agentIds = useMemo(() => agents.map((agent) => agent.id), [agents])
  // Where somebody else's agent lives is in its profile: read as the panel opens (@@@profile-read-on-show).
  const othersAgents = useMemo(() => agentIds.filter((id) => identities[id] && identities[id].owner_user_id !== user?.id), [agentIds, identities, user?.id])
  useReadShownProfiles(othersAgents)
  const agentStatuses = useAgentDisplayStatuses(agentIds)
  // gugu-dev#2745 Which of these agents are the group's bots (a topic's are its group's).
  const bots = useGroupBotMap(chatId)
  const agentModels = useAgentModelNames(agentIds)
  const agentEngines = useAgentEngineTypes(agentIds)
  const shownAgent = useShownAgentStatus() // #7199 角标 / 资料画的那一格:宿主闲时收回着 ≠ 不在线
  const unified = useUnifiedMembers(snapshot)
  const people = useMemo(() => unified.filter((member) => member.type === 'human'), [unified])
  const agentMembers = useMemo(() => unified.filter((member) => member.type === 'agent'), [unified])

  const ownSettings = useGroupChatSettings(settingsState ? null : chatId, snapshot ? groupRoleRevision(snapshot, user?.id) : undefined)
  const { settings, error: settingsError, reload: reloadSettings } = settingsState ?? ownSettings
  const reload = useCallback(async () => { reloadSettings(); await load() }, [reloadSettings, load])
  const organization = useOrganizationRoom(chatKind === 'group' && snapshot ? chatId : null, agentIds)
  const group = useGroupMemberPanelControls({
    organization,
    chatId,
    chatKind,
    settings,
    snapshot,
    identities,
    agentStatuses,
    currentUserId: user?.id ?? null,
    onReload: reload,
    onOpenUserChat,
    onWhisper,
  })

  // @@@6418 搜索:名字、主人、引擎、模型、设备,与行上看得见的字一致(看不见的字段不参与匹配)。
  // Each chat keeps its own search words and fold (its workspace node): switching chats, closing the panel, a remount or a
  // restart keeps them. A field back at its default is not kept.
  const [kept, keep] = useWorkspace<Partial<MembersView> | null>(['chats', chatId], 'members', null)
  const { query, myAgentsExpanded } = { ...MEMBERS_DEFAULT, ...kept }
  const setView = (patch: Partial<MembersView>) => {
    const next = Object.fromEntries(Object.entries({ ...kept, ...patch }).filter(([field, value]) => value !== MEMBERS_DEFAULT[field as keyof MembersView]))
    keep(Object.keys(next).length ? next as Partial<MembersView> : null)
  }
  const setQuery = (next: string) => setView({ query: next })
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const mobile = useMobileShell()

  // The row and profile use the same owner/source-group permission and mutation hook.
  const resolveEditControls = useListenModeEditControls({
    chatId,
    currentUserId: user?.id ?? null,
    settings,
    onAuthorityReload: reloadSettings,
    onReload: reload,
  })

  // 管理能力来自服务端;话题参与角色不授予改名权。
  const canRenameTopic = chatKind === 'topic' && settings?.can_manage === true
  // 引擎:presence 的 agent_type(这一行本来就订着它);没有就不画,❌ 默认成某个引擎。
  const engineLabel = useCallback((agent: GroupAgentItem): string | null => {
    const agentType = agentEngines[agent.id]
    return agentType ? getAgentTypeLabel(agentType) : null
  }, [agentEngines])

  const deviceLabel = useCallback((agentId: string): string | null => {
    // 与聊天标题栏、会话列表同一个判据与叫法(本机 / 咕咕云 / 设备名)。
    return agentLocationText(resolveAgentLocation(profilesById[agentId]?.device_id, devices), t)
  }, [devices, profilesById, t])

  // 普通成员不写「成员」(人人都是);只有群主、管理员这类特殊角色才标。
  const roleLabel = useCallback((role: GroupMemberRole): string | null => (
    role === 'owner'
      ? tContacts('profile.roles.owner')
      : role === 'admin' ? tContacts('profile.roles.admin') : null
  ), [tContacts])

  const aliases = useContactAliases()
  const { needle, shownPeople, shownAgents, nothingMatches, myAgents, organizationAgents, otherAgents } = visibleMemberRoster(people, agentMembers, {
    query, aliases, identities, currentUserId: user?.id, engineLabel, deviceLabel, agentModels, organization,
  })
  const myAgentsOpen = myAgentsExpanded || Boolean(needle)
  const toggleMyAgents = () => setView({ myAgentsExpanded: !myAgentsExpanded })
  const renderAgentRow = (member: UnifiedMember) => memberListAgentRow(member, {
    identities, currentUserId: user?.id, engineLabel, deviceLabel, agentModels, agentStatuses,
    roleLabel, resolveEditControls, shownAgent, group, bots, t, phone: mobile, organization,
  })

  return (
    <>
      <div
        data-testid="member-list-panel"
        data-chat-kind={chatKind}
        data-phone-group-roster={mobile ? '' : undefined}
        style={MEMBER_LIST_PANEL_STYLE}
      >
        {memberListHeader({ head, chatId, chatKind, topic }, {
          mobile, query, setQuery, topicName: chatName ?? null, canRenameTopic, showInvite: group.showInvite, t,
        })}

        {memberListSearch(snapshot, mobile, chatKind, query, setQuery, t)}
        {chatKind === 'group' && snapshot && <GroupCapacity chatId={chatId} />}

        {settingsError ? <div role="alert" style={MEMBER_LIST_ERROR_STYLE}>{settingsError}</div> : null}
        {group.errorLine}

        {memberListError(error, t)}

        <div ref={setScroller} data-growing-list="" data-member-list-scroll="" style={MEMBER_LIST_SCROLL_STYLE}>
          {nothingMatches ? (
            <div data-testid="member-list-no-match" style={MEMBER_LIST_EMPTY_STYLE}>{t('group.memberList.noMatches', { query: query.trim() })}</div>
          ) : null}
          {/* Not read yet, and nothing held to draw: the rows' places (@@@unknown-slot), ❌ an empty panel. */}
          {!snapshot ? (error ? null : <AwaitingNetwork><div aria-busy="true" data-testid="member-list-pending" className="flex flex-col gap-2 px-3 py-2">
            {['w-[40%]', 'w-[32%]', 'w-[46%]'].map(width => <Unknown key={width} className={`block h-8 ${width}`} />)}
          </div></AwaitingNetwork>) : <>
            {memberListPeople(shownPeople, needle, { identities, scroller, roleLabel, group, t, phoneGroup: mobile })}
            {memberListAgents({ myAgents, organizationAgents, organizationLabel: organization?.label, otherAgents, shownAgents, myAgentsOpen, toggleMyAgents, needle, scroller, renderAgentRow, t })}
          </>}
        </div>
        {chatKind === 'group' && <RosterExport chatId={chatId} userId={user?.id} members={unified} />}
      </div>
      {group.overlays}
    </>
  )
}

type MemberListTranslate = TFunction<'messaging'>
type MemberIdentities = Readonly<Record<string, Identity>>
type MemberRowLabels = {
  identities: MemberIdentities
  currentUserId: string | undefined
  engineLabel: (agent: GroupAgentItem) => string | null
  deviceLabel: (agentId: string) => string | null
  agentModels: ReturnType<typeof useAgentModelNames>
  organization: OrganizationRoom | null
}
type MemberRowControls = Pick<ReturnType<typeof useGroupMemberPanelControls>, 'profileTrigger' | 'rowActions'>

function visibleMemberRoster(
  people: UnifiedMember[],
  agentMembers: UnifiedMember[],
  { query, aliases, identities, currentUserId, engineLabel, deviceLabel, agentModels, organization }: MemberRowLabels & { query: string; aliases: Readonly<Record<string, string | null>> },
) {
  const needle = query.trim()
  const shownPeople = rankPickMatches(people, needle, member => [aliases[member.id], identities[member.id]?.display_name])
  const shownAgents = rankPickMatches(agentMembers, needle, member => {
    const agent = member.raw as GroupAgentItem
    const identity = identities[agent.id]
    return [
      identity?.display_name,
      identity ? agentOwnerDisplayName(identity, identities) : null,
      aliases[identity?.owner_user_id ?? ''],
      engineLabel(agent),
      agentModels[agent.id],
      deviceLabel(agent.id),
      organization?.agents.get(agent.id)?.line,
    ]
  })
  const nothingMatches = Boolean(needle) && shownPeople.length === 0 && shownAgents.length === 0
  // gugu-dev#181:一个任务一个 agent,群里我的 agent 越开越多 ⇒ 收成一组「我的 agent · N」,点开再看;搜索时摊开。
  const myAgents = shownAgents.filter((member) => identities[member.id]?.owner_user_id === currentUserId)
  // An organization's Agent is nobody's own: it says its title and who is in charge of it, in a section of its own.
  const notMine = shownAgents.filter((member) => identities[member.id]?.owner_user_id !== currentUserId)
  const organizationAgents = notMine.filter((member) => organization?.agents.has(member.id))
  const otherAgents = notMine.filter((member) => !organization?.agents.has(member.id))
  return { needle, shownPeople, shownAgents, nothingMatches, myAgents, organizationAgents, otherAgents }
}

function memberListAgentRow(member: UnifiedMember, {
  identities, currentUserId, engineLabel, deviceLabel, agentModels, agentStatuses, roleLabel, resolveEditControls, shownAgent, group, bots, t, phone, organization,
}: MemberRowLabels & {
  phone: boolean
  bots: ReadonlyMap<string, GroupBot>
  t: MemberListTranslate
  agentStatuses: ReturnType<typeof useAgentDisplayStatuses>
  roleLabel: (role: GroupMemberRole) => string | null
  resolveEditControls: ReturnType<typeof useListenModeEditControls>
  shownAgent: ReturnType<typeof useShownAgentStatus>
  group: MemberRowControls
}) {
  const agent = member.raw as GroupAgentItem
  const identity = identities[agent.id]
  const device = deviceLabel(agent.id)
  const engine = engineLabel(agent)
  const bot = bots.get(agent.id)
  const seat = organization?.agents.get(agent.id)
  const controls = identity
    ? resolveEditControls(toAgentProfile(
        agent,
        identity,
        shownAgent.status(agent.id, groupAgentDisplayStatus(agent, agentStatuses)),
        agentOwnerDisplayName(identity, identities),
      ))
    : undefined
  return (
    <MemberRow
      key={agent.id}
      memberId={agent.id}
      identity={identity}
      isAgent
      avatarSize={phone ? 36 : 'sm'}
      roleLabel={roleLabel(agent.role)}
      statusBadge={shownAgent.status(agent.id, groupAgentDisplayStatus(agent, agentStatuses))}
      profile={group.profileTrigger(agent.id)}
      actions={group.rowActions(agent.id)}
      bot={!!bot}
      metaCells={joinMeta(seat ? [seat.line] : [
        // 自己的 agent 已在「我的 agent」组里,不再写一遍主人。
        identity?.owner_user_id === currentUserId ? null : <span key="owner" data-agent-meta="owner"><AgentOwnerLabel ownerUserId={identity?.owner_user_id} ownerDisplayName={identity ? agentOwnerDisplayName(identity, identities) : null} /></span>,
        // 机器人没有引擎、模型、设备:它在别处运行,写「外部接入 · 来自哪里」。
        bot ? <span key="bot" data-agent-meta="bot-origin">{[t('group.bots.external'), bot.origin].filter(Boolean).join(' · ')}</span> : null,
        // 取不到就整格不渲染 —— 空得看得出来,❌ 没有「未知引擎」这种占位。
        engine && !bot ? <span key="engine" data-agent-meta="engine">{engine}</span> : null,
        agentModels[agent.id] && !bot ? <span key="model" data-agent-meta="model">{agentModels[agent.id]}</span> : null,
        device && !bot ? <span key="device" data-agent-meta="device">{device}</span> : null,
      ])}
      trailing={(
        <>
          <ListenModeToggle
            value={agent.listen_mode}
            onChange={controls?.onChangeListenMode
              ? (mode) => { void controls.onChangeListenMode?.(mode) }
              : undefined}
            busy={controls?.busy}
            bot={!!bot}
          />
          {controls?.editError ? <div role="alert" data-listen-mode-error={agent.id} style={MEMBER_ROW_ERROR_STYLE}>{controls.editError}</div> : null}
        </>
      )}
    />
  )
}

function memberListHeader(
  { head, chatId, chatKind, topic }: Pick<MemberListPanelProps, 'head' | 'chatId' | 'chatKind' | 'topic'>,
  { mobile, query, setQuery, topicName, canRenameTopic, showInvite, t }: {
    mobile: boolean
    query: string
    setQuery: (query: string) => void
    topicName: string | null
    canRenameTopic: boolean
    showInvite: boolean
    t: MemberListTranslate
  },
) {
  return (
    <HeaderSearch mobile={mobile && chatKind === 'topic'} value={query} onChange={setQuery} placeholder={t('group.memberList.search')} testId="member-list-search">{(searchButton) => head(
      chatKind === 'topic' ? (
        <>
          <span style={MEMBER_LIST_TITLE_STYLE}>{t('group.memberList.titleTopic')}</span>
          <div style={TOPIC_NAME_EDIT_STYLE} data-testid="topic-name-edit">
            <TopicNameEdit chatId={chatId} name={topicName} canEdit={canRenameTopic} />
          </div>
        </>
      ) : t('group.memberList.title'),
      // 群的「+」在标题行最右(GroupAddMenu,同群信息页成员行),❌ 标题下面一条通栏钮。
      <>{searchButton}{topic ? <TopicAddButton chat={topic} canAdd={topic.status === 'active' && showInvite} />
        : chatKind === 'group' ? <GroupAddMenu chatId={chatId} canAddMembers={showInvite} /> : null}</>,
    )}</HeaderSearch>
  )
}

function memberListSearch(
  snapshot: MemberListPanelProps['snapshot'], mobile: boolean, chatKind: MemberListPanelProps['chatKind'],
  query: string, setQuery: (query: string) => void, t: MemberListTranslate,
) {
  return snapshot && (!mobile || chatKind === 'group') ? (
    <div className={mobile ? "gg-phone-roster-search" : undefined} style={mobile ? { ...MEMBER_LIST_SEARCH_STYLE, paddingInline: 20 } : MEMBER_LIST_SEARCH_STYLE}>
      <SearchField
        className="flex-1"
        data-testid="member-list-search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t('group.memberList.search')}
        clearLabel={t('group.memberList.clearSearch')}
        onClear={() => setQuery('')}
      />
    </div>
  ) : null
}

function memberListError(error: MemberListPanelProps['error'], t: MemberListTranslate) {
  return error ? (
    <div
      data-testid="member-list-error"
      data-member-list-error={error}
      style={MEMBER_LIST_ERROR_STYLE}
    >
      {error === 'not-participant'
        ? t('group.memberList.notParticipant')
        : t('group.memberList.loadFailed')}
    </div>
  ) : null
}

function memberListPeople(shownPeople: UnifiedMember[], needle: string, {
  identities, scroller, roleLabel, group, t, phoneGroup,
}: {
  phoneGroup: boolean
  identities: MemberIdentities
  scroller: HTMLDivElement | null
  roleLabel: (role: GroupMemberRole) => string | null
  group: MemberRowControls
  t: MemberListTranslate
}) {
  return needle && shownPeople.length === 0 ? null : (
    <section data-member-section="human" style={MEMBER_LIST_ROWS_STYLE}>
      <SectionLabel trailing={<span aria-hidden="true" style={SECTION_COUNT_STYLE}>{shownPeople.length}</span>}>{t('group.memberList.sectionPeople')}</SectionLabel>
      {/* @@@growing-list: a section mounts the rows around the visible part of the panel's one scroller. */}
      <div data-member-section-rows="human">
        <GrowingList scroller={scroller} count={shownPeople.length} getKey={(index) => shownPeople[index]!.id} estimateSize={personRowEstimate} renderLine={(index) => {
          const member = shownPeople[index]!
          return (
            <MemberRow
              memberId={member.id}
              identity={identities[member.id]}
              isAgent={false}
              avatarSize={phoneGroup ? 36 : 'sm'}
              roleLabel={roleLabel((member.raw as GroupMemberItem).role)}
              // 在线态:人这一侧产品里没有真值 ⇒ 不给角标(❌ 不编一个「在线」出来)。
              statusBadge={undefined}
              profile={group.profileTrigger(member.id)}
              actions={group.rowActions(member.id)}
            />
          )
        }} />
      </div>
    </section>
  )
}

function memberListAgents({
  myAgents, organizationAgents, organizationLabel, otherAgents, shownAgents, myAgentsOpen, toggleMyAgents, needle, scroller, renderAgentRow, t,
}: {
  myAgents: UnifiedMember[]
  organizationAgents: UnifiedMember[]
  organizationLabel: string | undefined
  otherAgents: UnifiedMember[]
  shownAgents: UnifiedMember[]
  myAgentsOpen: boolean
  toggleMyAgents: () => void
  needle: string
  scroller: HTMLDivElement | null
  renderAgentRow: (member: UnifiedMember) => ReactNode
  t: MemberListTranslate
}) {
  return needle && shownAgents.length === 0 ? null : (
    <>
      {myAgents.length > 0 ? (
        <section data-member-section="agent" data-member-group="mine" style={MEMBER_LIST_NEXT_SECTION_STYLE}>
          <SectionLabel
            interactive
            role="button"
            tabIndex={0}
            aria-expanded={myAgentsOpen}
            trailing={<><span aria-hidden="true" style={SECTION_COUNT_STYLE}>{myAgents.length}</span><ChevronRight aria-hidden="true" style={myAgentsChevronStyle(myAgentsOpen)} /></>}
            onClick={toggleMyAgents}
            onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleMyAgents() } }}
          >
            {t('group.memberList.myAgents')}
          </SectionLabel>
          {myAgentsOpen ? <GrowingList scroller={scroller} count={myAgents.length} getKey={(index) => myAgents[index]!.id} estimateSize={agentRowEstimate} renderLine={(index) => renderAgentRow(myAgents[index]!)} /> : null}
        </section>
      ) : null}
      {organizationAgents.length > 0 ? (
        <section data-member-section="agent" data-member-group="organization" style={MEMBER_LIST_NEXT_SECTION_STYLE}>
          <SectionLabel trailing={<span aria-hidden="true" style={SECTION_COUNT_STYLE}>{organizationAgents.length}</span>}>{organizationLabel}</SectionLabel>
          <GrowingList scroller={scroller} count={organizationAgents.length} getKey={(index) => organizationAgents[index]!.id} estimateSize={agentRowEstimate} renderLine={(index) => renderAgentRow(organizationAgents[index]!)} />
        </section>
      ) : null}
      {otherAgents.length > 0 ? (
        <section data-member-section="agent" data-member-group="others" style={MEMBER_LIST_NEXT_SECTION_STYLE}>
          <SectionLabel trailing={<span aria-hidden="true" style={SECTION_COUNT_STYLE}>{otherAgents.length}</span>}>{t(myAgents.length + organizationAgents.length > 0 ? 'group.memberList.otherAgents' : 'group.memberList.sectionAgents')}</SectionLabel>
          <GrowingList scroller={scroller} count={otherAgents.length} getKey={(index) => otherAgents[index]!.id} estimateSize={agentRowEstimate} renderLine={(index) => renderAgentRow(otherAgents[index]!)} />
        </section>
      ) : null}
    </>
  )
}
