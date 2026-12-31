import { groupPanelError } from './groupPanelError'
import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { confirmDanger, removeOwnAgentPrompt } from '../../lib/confirmDanger'
import { useTranslation } from 'react-i18next'
import type { AgentDisplayStatus, GroupChatSettings, GroupCollabSnapshot, GroupMemberRole, ListenMode } from '@gugu/core/shared/types/chat'
import type { OrganizationRoom } from '@gugu/edition-api/contract/renderer'
import { MoreHorizontal } from '@/lib/icons'
import { chatService } from '../../lib/chat'
import { groupAgentDisplayStatus } from '../../lib/groupAgentStatus'
import { useShownAgentStatus } from './useAgentsOnCloudComputer'
import { canEditAgentListenMode, groupInviteAccess } from '../../lib/groupMemberPermissions'
import { transferGroupOwner } from '../../lib/groupAdmin'
import type { Identity } from '../../lib/displayIdentity'
import { MemberProfilePopover, MemberProfileRoot } from '../MemberProfilePopover'
import { Popover } from '../ui/Popover'
import type { MemberProfileCardModel, MemberProfileChatTarget, MemberProfileEditControls } from '../MemberProfileCard'
import { type ActiveMemberProfile, type MemberProfileHandle, agentOwnerDisplayName, memberShownName, toAgentProfile, toHumanProfile, withMyAliases } from '../memberProfileModels'
import { useContactAliases } from '../../hooks/useContactAliases'
import { IconButton } from '../ui/IconButton'
import { DropdownMenu, MenuItem } from '../ui/Menu'
import { useMobileShell } from '../../hooks/useMobileShell'
import { closeInfoTab } from '../../session/renderer/features/chats/chat-tabs/chat-layouts'
import { settingsErrorStyle } from './groupSettingsStyles'
import { agentHomeGroup } from '../../session/renderer/features/sidebar/inner-sidebar-scope'
import { isGroupBot } from './useGroupBots'
import { readChatSummaries } from '@/lib/chatSummariesBridge'

// @@@6418 群成员面板里「和人有关的操作」:邀请、点开资料卡(角色 / 收听模式 / 移出 / 发消息 / 悄悄话)、
// 行尾 ⋯ 快捷管理。原来这些只在设置抽屉的头像网格里有,面板只能看;现在面板是成员的唯一入口。
// 群和话题共用资料/移出;邀请与角色修改只在来源群。管理权限来自后端,owner-agent 控件独立。
// 入群申请❌ 在这里:申请是冲着人来的请求,和好友申请同归通讯录「新的请求」(NewFriendsPanel)。

const errorStyle: CSSProperties = { ...settingsErrorStyle, padding: '4px 14px' }

export function useGroupMemberPanelControls({ chatId, chatKind, settings, snapshot, identities, agentStatuses, currentUserId, onReload, onOpenUserChat, onWhisper, organization = null }: {
  chatId: string
  chatKind: 'group' | 'topic'
  settings: GroupChatSettings | null
  snapshot: GroupCollabSnapshot | null
  identities: Readonly<Record<string, Identity>>
  agentStatuses: Record<string, AgentDisplayStatus>
  currentUserId: string | null
  onReload: () => Promise<void>
  onOpenUserChat?: (target: MemberProfileChatTarget) => void
  onWhisper?: (target: MemberProfileChatTarget) => void
  organization?: OrganizationRoom | null
}) {
  const { t } = useTranslation(['messaging', 'contacts'])
  const viewerIsManager = settings?.can_manage === true
  const isGroup = chatKind === 'group'
  // 资料卡:每一行是它的 Trigger(payload = 那一行的资料),再点同一行就关。开着时错误显示在卡里。
  const [profileCard] = useState(() => Popover.createHandle<ActiveMemberProfile>())
  const [profileOpen, setProfileOpen] = useState(false)
  // 每行的 ⋯ 都是这一个菜单的 Trigger(payload = 成员 id):再点同一颗钮就关,点另一行的 ⋯ 菜单挪过去。
  const [manageMenu] = useState(() => DropdownMenu.createHandle<string>())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { profileCard.close(); manageMenu.close() }, [chatId, manageMenu, profileCard])

  const shownAgent = useShownAgentStatus() // #7199 资料卡画的那一格:宿主闲时收回着 ≠ 不在线
  const aliases = useContactAliases()
  const profileOf = useCallback((memberId: string): MemberProfileCardModel | null => {
    if (!snapshot || !Object.hasOwn(identities, memberId)) return null
    const identity = identities[memberId]
    const human = snapshot.humans.find((member) => member.id === memberId)
    if (human) return withMyAliases(toHumanProfile(human, identity), aliases)
    const agent = snapshot.agents.find((member) => member.id === memberId)
    return agent ? withMyAliases(toAgentProfile(agent, identity, shownAgent.status(agent.id, groupAgentDisplayStatus(agent, agentStatuses)), agentOwnerDisplayName(identity, identities)), aliases) : null
  }, [agentStatuses, aliases, identities, shownAgent, snapshot])

  const runMutation = useCallback(async (action: () => Promise<void>): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      await action()
      await onReload()
      return true
    } catch (err) {
      setError(groupPanelError(err, 'chat/group-members'))
      // @@@2247 失败后按权威名册重读:删不掉的幽灵行靠 allow-shrink 自愈,没权限的成员留着、错误显示出来。
      void onReload()
      return false
    } finally {
      setBusy(false)
    }
  }, [onReload])

  const canManage = useCallback((profile: MemberProfileCardModel) => (
    viewerIsManager && (!isGroup || profile.role !== 'owner') && profile.id !== currentUserId
  ), [currentUserId, isGroup, viewerIsManager])
  // Owners retain agent departure rights; listen-mode management is a separate permission.
  const ownsAgent = useCallback((profile: MemberProfileCardModel) => (
    !!currentUserId && profile.type === 'agent' && profile.ownerUserId === currentUserId
  ), [currentUserId])
  const canEditListenMode = useCallback((profile: MemberProfileCardModel) => (
    canEditAgentListenMode(profile, currentUserId, settings, isGroupBot(profile.id))
  ), [currentUserId, settings])
  const isSelfLeaving = useCallback((profile: MemberProfileCardModel) => (
    chatKind === 'topic' && profile.id === currentUserId
  ), [chatKind, currentUserId])
  const canRemove = useCallback((profile: MemberProfileCardModel) => organization?.agents.get(profile.id)?.removable
    ?? (canManage(profile) || ownsAgent(profile) || isSelfLeaving(profile)), [canManage, organization, ownsAgent, isSelfLeaving])
  const topicRemovalLabel = useCallback((profile: MemberProfileCardModel) => isSelfLeaving(profile)
    ? t('topic.leave') : t('createGroup.removeMember', { ns: 'contacts', name: memberShownName(profile) }), [isSelfLeaving, t])
  // Leaving a topic only stops its notifications; the source conversation can still read it. Say so where the action is.
  const topicRemovalHint = useCallback((profile: MemberProfileCardModel) => t(isSelfLeaving(profile) ? 'topic.leaveHint' : 'topic.removeHint'), [isSelfLeaving, t])

  const setRole = useCallback((profile: MemberProfileCardModel, role: GroupMemberRole) => (
    runMutation(() => chatService.setGroupMemberRole(chatId, profile.id, role))
  ), [chatId, runMutation])
  const setListenMode = useCallback((profile: MemberProfileCardModel, mode: ListenMode) => (
    runMutation(() => chatService.setAgentListenMode(chatId, profile.id, mode))
  ), [chatId, runMutation])
  // Only the owner sees it, only for another human (the database also requires both).
  const canTransferOwner = useCallback((profile: MemberProfileCardModel) => (
    isGroup && settings?.my_role === 'owner' && profile.type === 'human' && profile.id !== currentUserId
  ), [currentUserId, isGroup, settings?.my_role])
  // @@@ask-from-card - the profile card is a popover (--z-popover) above the confirmation dialog, so a confirmation
  // asked while it is open is drawn under it and its buttons cannot be clicked. Close the card first, then ask;
  // a failure is then shown on the panel's error line. The row ⋯ menu already closes itself on click.
  const ask = useCallback((args: Parameters<typeof confirmDanger>[0]) => {
    profileCard.close()
    return confirmDanger(args)
  }, [profileCard])
  const transferOwner = useCallback(async (profile: MemberProfileCardModel) => {
    const title = t('group.memberList.transferOwner')
    if (!(await ask({ title, description: t('group.memberList.transferOwnerConfirm', { name: memberShownName(profile) }), confirmLabel: title }))) return
    await runMutation(() => transferGroupOwner(chatId, profile.id))
  }, [ask, chatId, runMutation, t])
  // Removing someone from a group or topic (or leaving it) asks first, from the member menu and the profile card alike.
  const remove = useCallback(async (profile: MemberProfileCardModel) => {
    if (organization?.agents.has(profile.id)) {
      if (await ask({ title: t('group.memberList.removeOrganizationAgentTitle', { name: memberShownName(profile) }),
        description: t('group.memberList.removeOrganizationAgent'), confirmLabel: t('group.memberList.removeOwnAgentConfirm') }))
        await runMutation(() => organization.remove(profile.id))
      return
    }
    const title = !isGroup ? topicRemovalLabel(profile) : t('group.settings.removeMemberTitle')
    const description = !isGroup ? topicRemovalHint(profile) : t('group.settings.removeMember', { name: memberShownName(profile) })
    // My own agent: it stays in the group it lives in, when that is another group I am in (agentHomeGroup).
    const home = isGroup && ownsAgent(profile) ? agentHomeGroup(profile.id, readChatSummaries() ?? new Map()) : null
    if (!(await ask(isGroup && ownsAgent(profile) ? removeOwnAgentPrompt(memberShownName(profile), home && home.chatId !== chatId ? home.name : null) : { title, description, confirmLabel: title }))) return
    await runMutation(async () => { await chatService.removeGroupMember(chatId, profile.id) })
  }, [ask, chatId, isGroup, organization, ownsAgent, runMutation, t, topicRemovalHint, topicRemovalLabel])

  const editControlsFor = useCallback((profile: MemberProfileCardModel): MemberProfileEditControls | undefined => {
    const removable = canRemove(profile)
    const canChangeListenMode = canEditListenMode(profile)
    if (!removable && !canChangeListenMode) return undefined
    const canChangeRole = isGroup && canManage(profile)
    return {
      canChangeRole,
      onChangeRole: canChangeRole ? (role) => { void setRole(profile, role) } : undefined,
      onChangeListenMode: canChangeListenMode ? (mode) => { void setListenMode(profile, mode) } : undefined,
      transferOwner: canTransferOwner(profile)
        ? { onTransfer: () => { void transferOwner(profile) } }
        : undefined,
      canRemove: removable,
      removeLabel: !isGroup ? topicRemovalLabel(profile) : undefined,
      removeHint: !isGroup ? topicRemovalHint(profile) : undefined,
      onRemove: () => remove(profile),
      busy,
      editError: error,
    }
  }, [busy, canEditListenMode, canManage, canRemove, canTransferOwner, error, isGroup, remove, setListenMode, setRole, topicRemovalHint, topicRemovalLabel, transferOwner])

  const profileTrigger = useCallback((memberId: string): { handle: MemberProfileHandle; payload: ActiveMemberProfile } | null => {
    const profile = profileOf(memberId)
    return profile ? { handle: profileCard, payload: { member: profile, preferredSide: 'left' } } : null
  }, [profileCard, profileOf])


  // 没有邀请权限时「添加成员」还在(加自己的 agent),人类那一页换成原因(GroupAddMembersSheet)。
  const { showInvite } = groupInviteAccess(settings)
  const mobile = useMobileShell()


  const rowActions = useCallback((memberId: string): ReactNode => {
    const profile = profileOf(memberId)
    if (!profile || (!canRemove(profile) && !canEditListenMode(profile))) return null
    return (
      // 有 hover 的设备:行悬停/聚焦时才显形,隐藏时连点击一起关掉(看不见的钮不许点得到)。
      // 没有 hover 的触屏:一直显示 —— 否则管理者在手机上永远找不到它。
      <span
        data-kbd-scope=""
        className={mobile ? undefined : "pointer-events-none opacity-0 group-hover/member-row:pointer-events-auto group-hover/member-row:opacity-100 kbd-focus-within:pointer-events-auto kbd-focus-within:opacity-100 has-[[data-popup-open]]:pointer-events-auto has-[[data-popup-open]]:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"}
      >
        <DropdownMenu.Trigger handle={manageMenu} payload={memberId} onClick={(event) => event.stopPropagation()}
          render={<IconButton size="sm" aria-label={t('group.memberList.manage', { name: memberShownName(profile) })}><MoreHorizontal /></IconButton>} />
      </span>
    )
  }, [canEditListenMode, canRemove, manageMenu, mobile, profileOf, t])

  const overlays: ReactNode = (
    <>
      <DropdownMenu.Root handle={manageMenu} modal={false}>
        {({ payload }) => {
          const menuProfile = payload ? profileOf(payload) : null
          return menuProfile ? (
            <DropdownMenu.Content className={mobile ? 'gg-room-member-actions' : undefined} aria-label={t('group.memberList.manage', { name: memberShownName(menuProfile) })}>
              {/* Ordered by session/shared/menu-table.ts @@@menu-order (no click data; a short menu, so flat). Listen mode:
                  weekly, tuning how an agent joins in. Admin: set once per member, if ever. Remove: rare, destructive, last,
                  asks first. */}
              {canEditListenMode(menuProfile) ? (
                <MenuItem onClick={() => { void setListenMode(menuProfile, menuProfile.listenMode === 'active' ? 'passive' : 'active') }}>
                  {menuProfile.listenMode === 'active' ? t('group.memberList.setPassive') : t('group.memberList.setActive')}
                </MenuItem>
              ) : null}
              {isGroup && canManage(menuProfile) ? (
                <MenuItem onClick={() => { void setRole(menuProfile, menuProfile.role === 'admin' ? 'member' : 'admin') }}>
                  {menuProfile.role === 'admin' ? t('group.memberList.revokeAdmin') : t('group.memberList.makeAdmin')}
                </MenuItem>
              ) : null}
              {canRemove(menuProfile) ? (
                <MenuItem danger onClick={() => { void remove(menuProfile) }}>
                  {!isGroup ? <span className="flex flex-col gap-1">{topicRemovalLabel(menuProfile)}<small className="text-[length:var(--font-caption)] text-[var(--muted-fg)]">{topicRemovalHint(menuProfile)}</small></span>
                    : ownsAgent(menuProfile) ? t('group.memberList.agentLeave') : t('group.settings.removeMemberTitle')}
                </MenuItem>
              ) : null}
            </DropdownMenu.Content>
          ) : null
        }}
      </DropdownMenu.Root>
      <MemberProfileRoot handle={profileCard} onOpenChange={(open) => {
        setProfileOpen(open)
        if (open) { setError(null); manageMenu.close() }
      }}>
        {(opened) => {
          // 名册变了(改角色 / 改档位)要让已打开的卡跟着变:每次渲染按最新名册重建卡片模型。
          const member = profileOf(opened.member.id)
          if (!member) return null
          return (
            <MemberProfilePopover
              profile={{ ...opened, member }}
              onClose={() => profileCard.close()}
              onOpenChat={member.id !== currentUserId && onOpenUserChat ? (target) => {
                profileCard.close()
                if (mobile) closeInfoTab(chatId)
                onOpenUserChat(target)
              } : undefined}
              onWhisper={onWhisper ? (target) => { profileCard.close(); onWhisper(target) } : undefined}
              searchChatId={chatId}
              editControls={editControlsFor(member)}
            />
          )
        }}
      </MemberProfileRoot>
    </>
  )

  return { showInvite, rowActions, profileTrigger, overlays,
    errorLine: error && !profileOpen ? <div role="alert" style={errorStyle}>{error}</div> : null,
  }
}
