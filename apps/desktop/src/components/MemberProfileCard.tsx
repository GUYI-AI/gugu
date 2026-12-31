import { edition } from '@gugu/edition/renderer'
import { brand } from '@/lib/brand'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { useState, type ReactNode } from 'react'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import type { AgentDisplayStatus, GroupMemberRole, GroupMemberType, ListenMode } from '@gugu/core/shared/types/chat'
import { LISTEN_MODES } from '@gugu/core/shared/types/chat'
import { createContactQrPayload, createGuguQrUrl } from '@gugu/core/shared/qrPayload'
import { Avatar } from './Avatar'
import { AgentOwnerLabel } from './AgentOwnerLabel'
import { useAuth } from '../store/auth'
import { OwnedAgentNameEditor } from './contacts/OwnedAgentNameEditor'
import { SharePosterDialog } from './SharePosterDialog'
import { PersonalSharePreview } from './referralPreview/ReferralPreview'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { useAgentContactStatusLabel } from './contactAgentTone'
import { useAgentDisplayStatus } from '../hooks/useAgentDisplayStatus'
import { AgentHarnessModelChips } from './AgentHarnessModelChips'
import { Button } from './ui/Button'
import { AgentCardActions } from './AgentCardActions'
import { AddFriendAction } from './AddFriendAction'
import { CopyValue } from './CopyValue'
import { Hint } from './ui/Tooltip'
import { Unknown } from './ui/Unknown'
import { FieldList } from './contactsDetailControls'
import { cn } from '@/lib/cn'
import { FacemaskCircle, MessageCircle, Pencil, Search, Settings, Share } from '@/lib/icons'
import { Chip } from './ui/Chip'
import { groupBotPollLine, type GroupBot } from '../lib/groups/groupBots'
import { ProfileCardAction } from './contacts/ProfileCardAction'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useAgentSessionEntry } from '@/components/session-watch/useAgentSessionRow'
import type { AgentSession } from '@/session/renderer/features/sessions/stores/agent-sessions-bridge'
import { AliasInput } from './contacts/AliasInput'
import { PersonSafetyMenu } from './safety/PersonSafetyMenu'
import { useIpRegion } from './safety/useIpRegion'

// @@@float-one-edge (Refs #6104) — 名片是浮层:圆角 xl(12) + 一层 lift,❌ 不再叠描边。
const profileCardClass = 'gg-pop w-[284px] overflow-hidden rounded-xl bg-[var(--card)] text-[var(--fg)] shadow-[var(--shadow-lift)]'
// 放进底部面板(手机,#6836)时铺满宽度,圆角、底色归面板,卡片不再叠第二层外框。
const profileFillClass = 'gg-pop w-full text-[var(--fg)]'
const profileSingleClass = 'gg-pop--single'
// @@@panel-chrome 名片内一条左边线 16,头与正文之间只留白;只有管理区上方一条线(与全 app 同一个灰)。
const profileHeaderClass = 'gg-pop-ph flex items-center gap-3.5 pb-1 pl-4 pr-11 pt-4'
const profileHeaderTextClass = 'gg-pop-ph-text flex min-w-0 flex-col'
// 名字最多两行:窄卡里一行放不下的名字(agent 名常是一句话)折行,❌ 截成省略号。
const profileNameClass = 'gg-pop-pn min-w-0 line-clamp-2 [overflow-wrap:anywhere] text-base font-semibold leading-snug text-[var(--fg)]'
// 一行最多四颗，都是 ProfileCardAction：平时没有底色。四个格子的位置是固定的,第一颗的中心对着头像的中心,少几颗就空出右边。
const profileActionsClass = 'gg-pop-pacts px-4 pb-2 pt-2 has-[>div:empty]:hidden'
const profileActionRowClass = 'grid grid-flow-col auto-cols-fr'
const profileFieldsClass = 'gg-pop-fields gap-x-2 gap-y-1.5 px-4 pb-3.5'
const profileFieldRowClass = 'gg-pop-field-row col-span-2 grid grid-cols-subgrid items-start text-[length:var(--font-caption)] leading-[var(--lh-caption)]'
const profileFieldLabelClass = 'gg-pop-field-label whitespace-nowrap text-[var(--text-secondary)]'
const profileFieldValueClass = 'gg-pop-field-value min-w-0 [overflow-wrap:anywhere] text-[var(--text-secondary)]'
const profileAgentMetaClass = 'mt-1 flex min-w-0 items-start gap-2 text-xs leading-4 text-[var(--text-secondary)]'
const profileListenClass = 'gg-pop-lm mx-4 border-t border-[var(--border-subtle)] pb-4 pt-3'
const profileListenLabelClass = 'gg-pop-lml flex min-w-0 items-center gap-2 text-sm leading-5 text-[var(--fg)]'
const profileListenSegmentClass = 'gg-pop-lmseg ml-auto flex h-8 w-32 shrink-0 rounded-[var(--radius-control)] bg-[var(--listen-mode-bg)] p-[2px]'
const profileListenButtonBaseClass = 'gg-pop-lmseg-btn flex-1 rounded-[var(--radius-document)] border-none px-0 font-[inherit] text-xs font-medium !transition-[background,color] !duration-[var(--dur-fast)] !ease-[var(--ease)]'
const profileListenButtonActiveClass = 'gg-pop-lmseg-btn--on bg-[var(--listen-mode-active-bg)] text-[var(--fg)] shadow-[var(--listen-mode-active-shadow)]'
const profileListenButtonInactiveClass = 'bg-transparent text-[var(--listen-mode-fg)]'

// @@@1255 — 管理区表单（群角色 / 移出群聊）。
// 设计稿的 .pop 资料卡本身没有管理表单（管理控件在群设置抽屉里），故这里借用设置抽屉的
// aset-row / aset-sel / .tgl / aset-danger 习语，但按资料卡 popover 的紧凑尺度落地（标签/选择走
// --font-body，而非照抄抽屉的 13px）。色值复用代码库既有组件（asClass.profileDanger）。
const profileManageClass = 'gg-pop-manage flex flex-col gap-2.5 border-t border-[var(--border-color)] px-4 pb-4 pt-3'
const profileManageRowClass = 'gg-pop-manage-row flex items-center justify-between gap-3'
// 双行（标签+描述）行用 flex-start 顶对齐开关，对齐 .aset-row 与群设置抽屉 通知/邀请链接 行的既有写法。
const profileManageLabelClass = 'gg-pop-manage-label text-[length:var(--font-body)] font-medium text-[var(--fg)]'
const profileManageSelectClass = 'gg-pop-manage-sel max-w-[52%] shrink-0 cursor-pointer rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] px-2 py-1.5 text-[length:var(--font-body)] text-[var(--fg)] outline-none [font-family:inherit] focus:border-[var(--primary)] disabled:cursor-default disabled:opacity-60'
// @@@2322 危险项 hover 归 --danger-tint(spec:状态反馈唯一允许的色相);rest 底 #ef44440d 是静止装饰 tint,
// 无对应 token(--danger-tint 是 hover 档)、观感逐值保持 → 保留字面值。
const profileManageDangerClass = 'gg-pop-manage-danger !mt-0.5 w-full cursor-pointer rounded-lg border-0 bg-[var(--danger-tint)] !py-2.5 text-[length:var(--font-body)] font-medium text-[var(--danger-fg)] [font-family:inherit] transition-[background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:bg-[var(--danger-tint)] disabled:cursor-default disabled:opacity-50'
// @@@2247 - inline error line for a failed manage mutation, rendered inside the card portal (danger tint).
const profileManageErrorClass = 'gg-pop-manage-error mt-0.5 text-[length:var(--font-caption)] leading-[1.4] text-[var(--danger-fg)]'

function listenModeButtonClass(active: boolean): string {
  return cn(profileListenButtonBaseClass, active ? profileListenButtonActiveClass : profileListenButtonInactiveClass)
}

// ── Public types ──────────────────────────────────────────────────────────────

export interface MemberProfileCardModel {
  peerControls?: import('@/lib/messages/conversationPeer').PeerControls
  id: string
  guguNumber?: number | null
  /** Their own name: an @, a send and a share write this one. */
  displayName: string; removedAt?: string | null
  /** My alias for them, drawn in its place where only I read (memberShownName). */
  alias?: string | null
  avatar: string | null
  email: string | null
  /** Bio text from ContactUser.bio or agent profile. Null = no bio set. */
  bio?: string | null
  type: GroupMemberType
  ownerUserId?: string | null
  ownerDisplayName?: string | null
  /** My alias for the owner, drawn in place of their own name where I alone read it. */
  ownerAlias?: string | null
  role: GroupMemberRole
  profileScope?: 'group' | 'direct'
  /**
   * 'former' = 不在当前名册、只因发过消息而有资料(退群 / 被移出);成员列表不列他,消息气泡与资料卡照常。
   * 'unknown' = 名册还没读到:角色、档位画占位,不出管理控件 —— ❌ 当成已退群的「成员」。
   */
  membership?: 'current' | 'former' | 'unknown'
  agentStatus?: AgentDisplayStatus
  /** listen_mode from GroupAgentItem (agent-only, group scope). */
  listenMode?: ListenMode
}

export type MemberProfileChatTarget = {
  id: string
  displayName: string
  avatar: string | null
  email: string | null
  bio: string | null
  type: GroupMemberType
  /** 这个 agent 是某台机器上的一条会话:「发消息」打开的是它的会话页,❌ 另开一个空私聊。 */
  session?: AgentSession
}

// @@@profile-edit-controls - Rendered for a group owner/admin (role, remove) and for an agent's owner
// (listen mode, take it out of the group). Each handler is optional; the card renders only what is wired.
export interface MemberProfileEditControls {
  canChangeRole?: boolean
  onChangeRole?: (role: GroupMemberRole) => Promise<void> | void
  // @@@1208 (#857 收尾) listen-mode 变更:agent 的主人看它时父级才给这个回调,分段控件变可交互(否则只读镜像)。
  onChangeListenMode?: (mode: ListenMode) => Promise<void> | void
  /** The group owner looking at another human: hand the group over (asks first), or why this group cannot be handed over. */
  transferOwner?: { onTransfer: () => void } | { blockedReason: string }
  canRemove?: boolean
  removeLabel?: string
  /** What the removal does, shown under the button (topics: the person can still read it). */
  removeHint?: string
  onRemove?: () => Promise<void> | void
  busy?: boolean
  // @@@2247 - error text for the last manage-control mutation (remove / role / listen). The
  // card is a portal overlay, so the drawer-body error line renders BEHIND it and the owner sees nothing
  // (e.g. "移出群聊" on a ghost member fails fail-loud but silently). Surface it INSIDE the card instead.
  editError?: string | null
}

// @@@profile-alias - Provided only when the member is one of the viewer's contacts
// (self and non-contacts are absent from the contacts list, so they get no editor).
interface MemberProfileAliasControls {
  alias: string | null
  onSave: (alias: string) => Promise<void> | void
}

// ── Internal helpers ──────────────────────────────────────────────────────────

function AliasField({ controls }: { controls: MemberProfileAliasControls }) {
  const { t } = useTranslation('contacts')
  return (
    <div className={profileFieldRowClass}>
      <span className={profileFieldLabelClass}>{t('profile.alias')}</span>
      <label className="flex min-w-0 cursor-text items-center gap-1">
        <AliasInput data-profile-alias-input alias={controls.alias} onSave={controls.onSave}
          className="-mx-1 max-w-full px-1 [field-sizing:content] text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--text-secondary)]" />
        <Pencil aria-hidden className="size-3 shrink-0 text-[var(--faint-fg)]" />
      </label>
    </div>
  )
}

function DataRow({ field, label, value }: { field: string; label: string; value: ReactNode }) {
  return (
    <div className={profileFieldRowClass}>
      <span className={profileFieldLabelClass}>{label}</span>
      <span data-profile-field={field} className={profileFieldValueClass}>{value}</span>
    </div>
  )
}

const OrganizationLine = ({ label, value }: { label: string; value: ReactNode }) => <DataRow field="organization" label={label} value={value} />

// ── Main export ───────────────────────────────────────────────────────────────

type MemberProfileCardProps = {
  member: MemberProfileCardModel
  onOpenChat?: (target: MemberProfileChatTarget) => void
  onMentionAgent?: () => void
  // @@@whisper (#820) — 群聊模式下悄悄话入口；不显示在自己的资料卡上。
  onWhisper?: (target: MemberProfileChatTarget) => void
  /** 「查找 TA 的消息」:这个会话的全局搜索,带 in: 和 from: 两枚可删的标签。 */
  onFindMessages?: () => void
  editControls?: MemberProfileEditControls
  aliasControls?: MemberProfileAliasControls
  fill?: boolean
  /**
   * gugu-dev#2745 This member is a group bot: 「机器人」 by its name, where it runs instead of a device, 收到什么 instead of
   * the listen mode; no model, folders, session, whisper or share.
   */
  bot?: GroupBot | null
  /** Its creator's 「设置」 (the bot's settings page in the group info). */
  onOpenBotSettings?: () => void
  /** This member is an organization's Agent: the line its group says of it stands where an owner would. */
  organizationAgent?: { line: string | null }
}

function profileAvatarSize(phone: boolean, isSingle: boolean) {
  if (!phone) return 56
  return isSingle ? 64 : 44
}

export function MemberProfileCard(props: MemberProfileCardProps) {
  const { member, onOpenChat, fill = false } = props
  const { t } = useTranslation(['contacts', 'messaging'])
  const isAgent = member.type === 'agent'
  const identity = useAvatarIdentity(isAgent ? member.id : '')
  const shownName = useShownAgentName({ name: member.displayName, createdAt: isAgent ? identity?.created_at ?? undefined : undefined })
  const status = member.agentStatus
  const { presence } = useAgentDisplayStatus(isAgent ? member.id : null)
  const statusLabel = useAgentContactStatusLabel(status, presence.presentation)
  const { user } = useAuth()
  const phone = useMobileShell()
  const session = useAgentSessionEntry(isAgent ? member.id : null)
  const permissions = profilePermissions(props, isAgent, user?.id, session, t)
  const { isSingle } = permissions
  const share = useProfileShare(member, isAgent, user?.id)
  const region = useIpRegion(isAgent ? null : member.id)
  const { showShare, setShowShare, shareQrValue, SelfOrContactShare } = share

  const handleOpenChat = () => {
    if (!onOpenChat) return
    onOpenChat({
      id: member.id,
      displayName: member.displayName,
      avatar: member.avatar,
      email: member.email,
      bio: member.bio ?? null,
      type: member.type,
      session,
    })
  }

  // Keep the actual avatar at the card's size; badges must remain outside its bounds. One size for people and agents.
  const groupPhone = phone && !isSingle
  const avatarSize = profileAvatarSize(phone, isSingle)
  const listenHeading = t('profile.listenModeDescription')

  return (
    <>
    <div data-member-card="" data-phone-member-card={phone || undefined} className={cn('relative', fill ? profileFillClass : profileCardClass, isSingle && profileSingleClass)}>
      <PersonSafetyMenu className="absolute right-2 top-2" person={{ id: member.id, name: member.displayName, ownerUserId: member.ownerUserId }} />
      {/* ── Header: avatar + name + tag (prototype .ph, line 445-446) ── */}
      {profileHeader(member, { isAgent, shownName, avatarSize, statusLabel: props.bot ? '' : statusLabel, phone, bot: !!props.bot, botTag: t('message.botTag', { ns: 'messaging' }), inGroup: permissions.isGroupProfile, organizationAgent: props.organizationAgent })}

      {profileActions(props, permissions, handleOpenChat, t, user?.id)}
      {groupPhone && profileListenMode(props, permissions, listenHeading, t)}
      {/* The group agent keeps identity fields only; other profiles preserve their existing fields. */}
      {profileDataFields(props, permissions, share, region, t)}
      {!groupPhone && profileListenMode(props, permissions, listenHeading, t)}
      {profileManage(props, permissions, user?.id, t)}
    </div>
    {showShare && shareQrValue ? (
      <SelfOrContactShare
        title={member.displayName}
        subtitle={brand().wordmark}
        qrValue={shareQrValue}
        onClose={() => { setShowShare(false) }}
      />
    ) : null}
    </>
  )
}

type ProfileTranslate = TFunction<['contacts', 'messaging']>

function profilePermissions(
  { member, onOpenChat, editControls, bot }: MemberProfileCardProps,
  isAgent: boolean, userId: string | undefined, session: AgentSession | undefined, t: ProfileTranslate,
) {
  // single = direct scope (not in a group) → matches prototype .pop.single
  const isSingle = member.profileScope !== 'group'
  const isGroupProfile = !isSingle
  // 别人的 agent 不能私聊(#509):不画能点的「发消息」(#6832)。通讯录那边同一条规则见 ContactsPanel 的 isOwnedAgent。
  // An agent's「发消息」opens its session and nothing else (#622): no session found → no button, ❌ a DM fallback. The DM
  // itself stays reachable where the product offers it; only this entry is closed.
  const canOpenChat = !!onOpenChat && !bot && (!isAgent || (member.ownerUserId === userId && !!session))
  const editBusy = !!editControls?.busy
  const rosterUnknown = member.membership === 'unknown'
  const showEdits = isGroupProfile && !rosterUnknown && (editControls?.canChangeRole || editControls?.canRemove || editControls?.transferOwner)
  const roleLabel = profileRoleLabel(rosterUnknown, member.role, t)

  // Listen-mode (收听模式): agent-only, group scope.
  // member.listenMode comes from GroupAgentItem.listen_mode via toAgentProfile.
  // Defaults to 'active' when absent (matches DB default).
  const showListenMode = isAgent && isGroupProfile
  const listenMode: ListenMode = member.listenMode ?? 'active'
  // @@@1208 (#857 收尾) 仅当父级(agent 的主人)接了 onChangeListenMode 才让分段控件可交互;否则只读镜像。
  const canEditListenMode = showListenMode && !!editControls?.onChangeListenMode

  return { isAgent, isSingle, isGroupProfile, canWhisper: isGroupProfile && member.id !== userId && !bot, canOpenChat, editBusy, rosterUnknown, showEdits, roleLabel, showListenMode, listenMode, canEditListenMode }
}

function profileRoleLabel(rosterUnknown: boolean, role: MemberProfileCardModel['role'], t: ProfileTranslate) {
  if (rosterUnknown) return <Unknown />
  return role === 'owner' ? t('profile.roles.owner') : role === 'admin' ? t('profile.roles.admin') : t('profile.roles.member')
}

type ProfilePermissions = ReturnType<typeof profilePermissions>

function useProfileShare(member: MemberProfileCardModel, isAgent: boolean, userId: string | undefined) {
  // @@@share — 只分享人 (#1111):复用 contact QR 分享卡,由咕咕号生成 add-me QR;无咕咕号 → 按钮禁用并说明原因。
  const [showShare, setShowShare] = useState(false)
  const shareQrValue =
    !isAgent && typeof member.guguNumber === 'number' && Number.isInteger(member.guguNumber) && member.guguNumber > 0
      ? createGuguQrUrl(createContactQrPayload(member.guguNumber))
      : null
  const SelfOrContactShare = member.id === userId ? PersonalSharePreview : SharePosterDialog
  return { showShare, setShowShare, shareQrValue, SelfOrContactShare }
}

function profileHeader(
  member: MemberProfileCardModel,
  { isAgent, shownName, avatarSize, statusLabel, phone, bot, botTag, inGroup, organizationAgent }: {
    isAgent: boolean
    shownName: string
    avatarSize: number
    statusLabel: string
    phone: boolean
    bot: boolean
    botTag: string
    inGroup: boolean
    organizationAgent: MemberProfileCardProps['organizationAgent']
  },
) {
  const status = member.agentStatus
  // What the organization says by the name, on a card opened in a group: of the person, or of an Agent's owner.
  const { MemberMark } = edition.directory
  const personId = isAgent ? member.ownerUserId : member.id
  const mark = MemberMark && inGroup && personId ? <MemberMark personId={personId} agentId={isAgent ? member.id : undefined} /> : null
  const marked = (name: ReactNode) => mark ? <div className="flex min-w-0 items-center gap-2">{name}{mark}</div> : name
  return (
    <div className={profileHeaderClass}>
      <div style={{ width: avatarSize, height: avatarSize, flexShrink: 0, position: 'relative' }}>
        <Avatar
          name={shownName}
          avatarUrl={member.avatar}
          seed={member.id}
          size={avatarSize}
          isAgent={isAgent}
          agentStatus={status}
        />
      </div>
      <div className={profileHeaderTextClass} style={{ flex: 1, minWidth: 0 }}>
        {/* A bot's name is changed on its settings page (gugu-dev#2745); its 机器人 tag sits by the name. */}
        {bot ? <div className="flex min-w-0 items-center gap-2"><span className={profileNameClass}>{shownName}</span><Chip appearance="filled" className="shrink-0" data-profile-bot-tag="true">{botTag}</Chip></div>
          : marked(isAgent ? <OwnedAgentNameEditor key={member.id} agentId={member.id} name={member.displayName} ownerUserId={member.ownerUserId} status={status} membership={member.membership} className={cn('text-base font-semibold', !phone && '[--control-h-sm:24px]')}><span className={profileNameClass}>{shownName}</span></OwnedAgentNameEditor> : <div className={profileNameClass}>{member.displayName}</div>)}
        {/* One metadata line, the same cells-with-gap idiom as the agent's row in the member list. */}
        {isAgent ? (
          <div data-profile-agent-meta className={profileAgentMetaClass}>
            {statusLabel ? <span className="shrink-0">{statusLabel}</span> : null}
            <span className="min-w-0 line-clamp-2 [overflow-wrap:anywhere]" data-profile-agent-owner>{organizationAgent ? organizationAgent.line : <AgentOwnerLabel ownerUserId={member.ownerUserId} ownerDisplayName={member.ownerDisplayName} />}</span>
          </div>
        ) : null}
        {/* 状态与主人那行之下:harness 与模型两枚胶囊(owner 11-26「看不出它是什么智能体」)。 */}
        {isAgent && !bot ? <AgentHarnessModelChips agentId={member.id} className="mt-2" /> : null}
      </div>
    </div>
  )
}

function profileActions(
  { member, onWhisper, onFindMessages, onMentionAgent, bot, onOpenBotSettings }: MemberProfileCardProps,
  { isAgent, canOpenChat, canWhisper }: ProfilePermissions,
  handleOpenChat: () => void,
  t: ProfileTranslate,
  userId: string | undefined,
) {
  return (
    <div className={profileActionsClass}><div className={profileActionRowClass}>
      {isAgent ? <AgentCardActions onMention={onMentionAgent} onOpenSession={canOpenChat ? handleOpenChat : undefined} /> : <>
        {canOpenChat ? <ProfileCardAction stacked icon={MessageCircle} label={t('profile.sendMessageShort')} title={t('common.sendMessage')} testId="member-profile-send-message-button" onClick={handleOpenChat} /> : null}
        {!bot && !member.removedAt ? <AddFriendAction key={member.id} peer={{ id: member.id, name: member.displayName, avatarUrl: member.avatar }} currentUserId={userId ?? null} /> : null}
      </>}

      {/* 悄悄话 — 群聊里查看他人且父组件提供 onWhisper 时显示（对标设计稿 .pbtn.hide-single）。 */}
      {canWhisper && onWhisper ? (
        <ProfileCardAction stacked
          icon={FacemaskCircle}
          label={t('profile.whisper')}
          onClick={() => {
            onWhisper({
              id: member.id,
              displayName: member.displayName,
              avatar: member.avatar,
              email: member.email,
              bio: member.bio ?? null,
              type: member.type,
            })
          }}
        />
      ) : null}

      {onFindMessages ? (
        <ProfileCardAction stacked icon={Search} label={t('profile.findMessagesShort')} title={t('profile.findMessages')}
          testId="member-profile-find-messages-button" onClick={onFindMessages} />
      ) : null}

      {bot && onOpenBotSettings ? (
        <ProfileCardAction stacked icon={Settings} label={t('group.bots.settings', { ns: 'messaging' })} testId="member-profile-bot-settings" onClick={onOpenBotSettings} />
      ) : null}

    </div></div>
  )
}

function profileDataFields(
  { member, aliasControls, bot }: MemberProfileCardProps,
  { isAgent, isGroupProfile, roleLabel }: ProfilePermissions,
  { shareQrValue, setShowShare }: ReturnType<typeof useProfileShare>,
  region: ReturnType<typeof useIpRegion>,
  t: ProfileTranslate,
) {
  const { ProfileLines } = edition.directory
  return ProfileLines || member.bio || member.email || bot || !(isAgent && isGroupProfile) ? (
    // The organization may have nothing to say, which leaves a card without other fields an empty list.
    <FieldList className={cn(profileFieldsClass, 'empty:hidden')}>
      {member.bio ? <DataRow field="bio" label={t('profile.bio')} value={member.bio} /> : null}
      {bot ? <DataRow field="bot-origin" label={t('group.bots.runsOn', { ns: 'messaging' })} value={<>
        <div>{[t('group.bots.external', { ns: 'messaging' }), bot.origin].filter(Boolean).join(' · ')}</div>
        <div>{groupBotPollLine((key, options) => t(key, { ...options, ns: 'messaging' }), bot, Date.now())}</div>
      </>} /> : null}
      {member.email ? <DataRow field="email" label={t('profile.email')} value={member.email} /> : null}
      {region ? <DataRow field="ip-region" label={region.label} value={region.value} /> : null}
      {ProfileLines ? <ProfileLines key={member.id} id={member.id} Line={OrganizationLine} /> : null}
      {!(isAgent && isGroupProfile) ? (
        <>
          {/* key: one popover card shows member after member; a draft, pending save or failure belongs to one of them. */}
          {aliasControls ? <AliasField key={member.id} controls={aliasControls} /> : null}
          {isGroupProfile ? (
            <DataRow field="role" label={t('profile.groupRole')} value={roleLabel} />
          ) : null}
          <DataRow field="id" label={t('common.guguNumber')} value={member.guguNumber == null ? t('common.unassigned') : (
            <span className="inline-flex h-[1lh] items-center gap-3">
              <CopyValue bare pressValue feedback="inline" value={String(member.guguNumber)} message={t('common.copiedGuguNumber')} />
              {shareQrValue && !bot ? (
                <ButtonPrimitive aria-label={t('common.share')} title={t('common.share')} data-testid="member-profile-share-button" onClick={() => setShowShare(true)}
                  className="gg-pop-share group/share relative inline-flex after:absolute after:-inset-y-2 after:-right-2 after:-left-px cursor-pointer items-center border-0 bg-transparent p-0 text-[inherit]">
                  <Share aria-hidden className="size-3.5 shrink-0 text-[var(--faint-fg)] group-hover/share:text-[var(--fg)]" />
                </ButtonPrimitive>
              ) : null}
            </span>
          )} />
        </>
      ) : null}
    </FieldList>
  ) : null
}

function profileListenMode(
  { member, editControls, bot }: MemberProfileCardProps,
  { showListenMode, rosterUnknown, listenMode, canEditListenMode, editBusy, showEdits }: ProfilePermissions,
  listenHeading: string, t: ProfileTranslate,
) {
  return showListenMode ? (
    <div className={profileListenClass}>
      <div className="flex h-8 items-center gap-3">
        <div className={profileListenLabelClass}>{bot ? t('group.bots.receives', { ns: 'messaging' }) : listenHeading}</div>
        {/* A bot's 收到什么 is said, not switched, on its card: whoever may change it does so on its settings page. */}
        {bot ? <span className="ml-auto text-sm text-[var(--muted-fg)]" data-profile-bot-receives={member.id}>{rosterUnknown ? <Unknown /> : t(listenMode === 'active' ? 'group.bots.listenActive' : 'group.bots.listenPassive', { ns: 'messaging' })}</span> : (
        <div className={profileListenSegmentClass} role="group" aria-label={listenHeading}>
          {rosterUnknown ? <Unknown /> : LISTEN_MODES.map((mode) => (
            <Hint key={mode} label={t(`group.memberList.listen.${mode}Hint`, { ns: 'messaging' })} side="top">
              <button
                type="button"
                className={listenModeButtonClass(listenMode === mode)}
                aria-pressed={listenMode === mode}
                disabled={canEditListenMode ? editBusy : undefined}
                style={{ cursor: canEditListenMode ? 'pointer' : 'default' }}
                onClick={canEditListenMode ? () => { void editControls?.onChangeListenMode?.(mode) } : undefined}
              >
                {mode === 'passive' ? t('profile.listenModes.passive') : t('profile.listenModes.proactive')}
              </button>
            </Hint>
          ))}
        </div>)}
      </div>
      {/* 只接了档位的卡(消息头像 / 话题)没有下面那块管理区,没改成的原因就写在分段下面。 */}
      {!showEdits && editControls?.editError ? (
        <div className={profileManageErrorClass} role="alert" data-profile-edit-error={member.id}>
          {editControls.editError}
        </div>
      ) : null}
    </div>
  ) : null
}

function profileManage(
  { member, editControls }: MemberProfileCardProps,
  { showEdits, editBusy, isAgent }: ProfilePermissions,
  userId: string | undefined, t: ProfileTranslate,
) {
  return showEdits ? (
    <div className={profileManageClass}>
      {editControls?.canChangeRole ? (
        <div className={profileManageRowClass}>
          <span className={profileManageLabelClass}>{t('profile.groupRole')}</span>
          <select
            data-profile-role-select={member.id}
            className={profileManageSelectClass}
            value={member.role}
            disabled={editBusy}
            onChange={(event) => editControls.onChangeRole?.(event.target.value as GroupMemberRole)}
          >
            {/* Ownership is not a role pick: it moves through the transfer action below. */}
            {(['admin', 'member'] as const).map((role) => <option key={role} value={role}>{role === 'admin' ? t('profile.roles.admin') : t('profile.roles.member')}</option>)}
          </select>
        </div>
      ) : null}
      {profileTransferOwnerButton(member.id, editControls?.transferOwner, editBusy, t)}
      {profileTransferOwnerHint(member.id, editControls?.transferOwner)}
      {editControls?.canRemove ? (
        <button
          type="button"
          data-profile-remove-button={member.id}
          className={profileManageDangerClass}
          onClick={() => editControls.onRemove?.()}
          disabled={editBusy}
        >
          {editControls.removeLabel ?? (isAgent && member.ownerUserId === userId ? t('group.memberList.agentLeave', { ns: 'messaging' }) : t('profile.removeFromGroup'))}
        </button>
      ) : null}
      {editControls?.canRemove && editControls.removeHint ? (
        <div className="text-[length:var(--font-caption)] leading-[1.4] text-[var(--muted-fg)]" data-profile-remove-hint={member.id}>{editControls.removeHint}</div>
      ) : null}
      {editControls?.editError ? (
        <div className={profileManageErrorClass} role="alert" data-profile-edit-error={member.id}>
          {editControls.editError}
        </div>
      ) : null}
    </div>
  ) : null
}

function profileTransferOwnerButton(
  memberId: string, transfer: MemberProfileEditControls['transferOwner'], editBusy: boolean, t: ProfileTranslate,
) {
  if (!transfer) return null
  return (
    <Button
      size="sm"
      variant="secondary"
      data-profile-transfer-owner={memberId}
      className="w-full"
      onClick={'onTransfer' in transfer ? transfer.onTransfer : undefined}
      disabled={editBusy || !('onTransfer' in transfer)}
    >
      {t('group.memberList.transferOwner', { ns: 'messaging' })}
    </Button>
  )
}

function profileTransferOwnerHint(memberId: string, transfer: MemberProfileEditControls['transferOwner']) {
  return transfer && 'blockedReason' in transfer ? (
    <div className="text-[length:var(--font-caption)] leading-[1.4] text-[var(--muted-fg)]" data-profile-transfer-owner-hint={memberId}>{transfer.blockedReason}</div>
  ) : null
}
