import { shownAs } from '../../lib/contactDisplayName'
import { PhoneChatToolRows } from './GroupInfoRows'
import type { PeerControls } from '@/lib/messages/conversationPeer'
import { useGroupDetailsEntryHintCompletion } from '@/lib/messages/groupDetailsEntryHint'
import { useEffect, useState, type ReactNode } from 'react'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useChatStore } from '@/store/chatContext'
import { useAuth } from '@/store/auth'
import { useTranslation } from 'react-i18next'
import type { AgentDisplayStatus, ChatItem, GroupCollabSnapshot, MessageItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { AUTOMATION_TEST_IDS } from '../../lib/automationDom'
import type { MemberProfileCardModel, MemberProfileChatTarget } from '../MemberProfileCard'
import { MemberProfileAvatarButton } from '../MemberProfileAvatarButton'
import { MemberProfilePopover, MemberProfileRoot } from '../MemberProfilePopover'
import { Popover } from '../ui/Popover'
import type { ActiveMemberProfile } from '../memberProfileModels'
import { groupRoleRevision, useGroupChatSettings, type GroupChatSettingsState } from './useGroupChatSettings'
import { GroupMembersSection } from './GroupMembersSection'
import type { OpenablePage } from './useSettingsPages'
import { MemberListPanel, type MemberListPanelProps } from './MemberListPanel'
import { GroupAgentFloodSettings } from './GroupAgentFloodSettings'
import { PersonAliasRow } from './GroupInfoRows'
import { ChatManagementActions, PhoneChatDetails } from './ChatManagementActions'
import { SettingsPageHead } from './groupSettingsUi'
import { settingsDangerRowStyle, settingsSectionLabelStyle } from './groupSettingsStyles'
import { useCloseTopic } from './useCloseTopic'
import { useFocusedFieldAboveKeyboard } from './useFocusedFieldAboveKeyboard'
import { ChatDetailsQuickActions } from './ChatDetailsQuickActions'
import { AgentDmWebhookPages } from './AgentDmWebhookPages'
import { WebhookEntry } from './WebhookEntry'
import { ownAgentPeer } from './dmWebhookPeer'
import { DetailsGroupTitle, DetailsPage } from '../details/DetailsParts'
import { TopicDetailsMain } from './TopicDetailsMain'
import { COLOR_MUTED } from './chatPresentation'
import { useRoomCollab } from '../../hooks/useRoomCollab'

// 从 ChatAreaPanel 拆出来的(那份文件行数冻结,#7199 给它加「吃一个会话 id」时腾的位置)。
// 群信息 / 会话信息(owner 10-26):成员、公告、设置合成一枚页签(chat-info),桌面在对话旁边、手机是整页。
// 页签本身就是标题和 ×:桌面上一级页不画页头,手机左上返回 = 关掉这一页。
type ChatSettingsPanelProps = ChatRightPanelBodyProps & { mobile?: boolean; visible?: boolean; peerControls?: PeerControls }

export function ChatSettingsPanel({ mobile = false, visible = true, peerControls, ...body }: ChatSettingsPanelProps) {
  const { activeChat, onClose, currentUserId, onSetNotificationLevel, onTogglePinned } = body
  useGroupDetailsEntryHintCompletion(visible && activeChat.kind === 'group')
  const { t } = useTranslation('messaging')
  const actions = { activeChat, onSetNotificationLevel, onTogglePinned }
  // A private chat with one's own agent takes webhooks as a group does; its list opens in place of these details.
  const [webhooksFor, setWebhooksFor] = useState<string | null>(null)
  const ownAgent = ownAgentPeer(activeChat, body.memberProfiles, body.currentUserId)
  if (ownAgent && webhooksFor === activeChat.id) return (
    <DetailsPage testId="chat-settings-panel">
      <AgentDmWebhookPages key={activeChat.id} chatId={activeChat.id} agentName={ownAgent.displayName} onBack={() => setWebhooksFor(null)} />
    </DetailsPage>
  )
  const webhookEntry = ownAgent && <WebhookEntry chatId={activeChat.id} phone={mobile} onOpen={() => setWebhooksFor(activeChat.id)} testId="dm-settings-webhooks" />
  // Topics open on details unless the phone explicitly requested the roster.
  if (activeChat.kind === 'topic' && activeChat.source_chat_id) {
    const sourceChatId = activeChat.source_chat_id
    const members = (back: () => void) => <TopicMembers key={activeChat.id} topic={activeChat} sourceChatId={sourceChatId} onClose={back} mobile={mobile} onWhisper={body.onWhisper} onOpenUserChat={body.onOpenUserChat} />
    if (mobile && body.initialPage === 'members') return members(onClose)
    const details = <TopicDetailsMain key={activeChat.id} chat={activeChat} opening={body.opening} currentUserId={currentUserId} onClose={mobile ? onClose : undefined}
      onSetNotificationLevel={onSetNotificationLevel} onTogglePinned={onTogglePinned} membersPage={members} />
    return mobile ? <SettingsPanelFrame>{details}</SettingsPanelFrame> : details
  }
  const panel = peerControls?.openProfile !== false && <ChatRightPanelBody {...body} mobile={mobile} />
  // 桌面上私聊的「详情」和群、话题是同一张页(DetailsPage 的边距和部件);手机照旧是带页头的整页。
  if (!mobile && activeChat.kind !== 'group') return (
    <DetailsPage testId="chat-settings-panel">
      {activeChat.kind === 'dm' && !ownAgent && <ChatDetailsQuickActions hideApps={peerControls?.apps === false} chatId={activeChat.id} />}
      {panel}
      <DetailsGroupTitle>{t('group.settings.sectionChat')}</DetailsGroupTitle>
      <ChatManagementActions {...actions} appearance="details" />
      {webhookEntry}
    </DetailsPage>
  )
  return (
    <SettingsPanelFrame>
      {activeChat.kind === 'group' ? panel : (
        <PhoneChatDetails {...actions} onClose={onClose} footer={webhookEntry}>
          {panel}
          <PhoneChatToolRows chatId={activeChat.id} hideApps={peerControls?.apps === false} />
        </PhoneChatDetails>
      )}
    </SettingsPanelFrame>
  )
}

function SettingsPanelFrame({ children }: { children: ReactNode }) {
  const frame = useFocusedFieldAboveKeyboard<HTMLDivElement>()
  return <div ref={frame} data-testid="chat-settings-panel" className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
}

function TopicMembers({ topic, sourceChatId, onClose, mobile, onWhisper, onOpenUserChat }: Pick<ChatRightPanelBodyProps, 'onWhisper' | 'onOpenUserChat'> & { topic: ChatItem; sourceChatId: string; onClose: () => void; mobile: boolean }) {
  const { t } = useTranslation('messaging')
  const closeTopic = useCloseTopic()
  const { snapshot, error, reload, authorityRevision } = useRoomCollab(topic.id, 'topic', sourceChatId)
  const { user } = useAuth()
  const settings = useGroupChatSettings(topic.id, snapshot ? groupRoleRevision(snapshot, user?.id) : undefined, authorityRevision)
  return <SettingsPanelFrame>
    <MemberListPanel chatId={topic.id} chatKind="topic" topic={topic} chatName={topic.name ?? ''}
      snapshot={snapshot} error={error} onReload={reload} settingsState={settings} onWhisper={onWhisper} onOpenUserChat={onOpenUserChat}
      head={(title, action) => <SettingsPageHead title={title} action={action} mobile={mobile} onClose={mobile ? onClose : undefined} />} />
    {settings.settings?.can_archive_topic ? <div className="px-3 pb-4"><div role="button" data-testid="topic-settings-delete" style={settingsDangerRowStyle} onClick={() => closeTopic(topic.id, topic.name ?? '', onClose)}>{t('chatList.deleteTopic')}</div></div> : null}
  </SettingsPanelFrame>
}

const PHONE_FIRST_HEADING = { ...settingsSectionLabelStyle, marginTop: 12 }

interface ChatRightPanelBodyProps {
  activeChat: ChatItem
  /** Where it opens (the members' button: their list); nothing goes back past it. */
  initialPage?: OpenablePage
  /** Which open of the info tab this is (its `at`): the page stack walked in it comes back after a restart. */
  opening: number | undefined
  messages: MessageItem[]
  onClose: () => void
  onSetNotificationLevel: (level: NotificationLevel) => Promise<void>
  onTogglePinned: (pinned: boolean) => Promise<void>
  memberProfiles: MemberProfileCardModel[]
  currentUserId: string | null
  onOpenUserChat?: (target: MemberProfileChatTarget) => void
  // @@@whisper (#820) — 悄悄话回调透传到内部 MemberProfilePopover。
  onWhisper?: (target: MemberProfileChatTarget) => void
  groupSettings?: GroupChatSettingsState
  groupCollabSnapshot: GroupCollabSnapshot | null
  /** Why the roster could not be read: its members' page says so. */
  groupCollabError?: MemberListPanelProps['error']
  groupAgentStatuses: Record<string, AgentDisplayStatus>
  onReloadGroupCollab: () => Promise<void>
  onLeaveGroup: () => Promise<void>
  onDissolveGroup: () => Promise<void>
}

// @@@right-panel-body - One right-side surface for DM + group + mobile. Members section differs by chat
// kind (group gets the rich role-switching list, DM keeps the simple peer card), then ChatManagementActions.
function ChatRightPanelBody({ mobile, activeChat, initialPage, opening, onClose, onSetNotificationLevel, onTogglePinned, memberProfiles, currentUserId, onOpenUserChat, onWhisper, groupSettings, groupCollabSnapshot, groupCollabError, onReloadGroupCollab, onLeaveGroup, onDissolveGroup }: ChatSettingsPanelProps) {
  const { t } = useTranslation('messaging')
  const [profileCard] = useState(() => Popover.createHandle<ActiveMemberProfile>())
  const isGroupChat = activeChat.kind === 'group'

  useEffect(() => {
    profileCard.close()
  }, [activeChat.id, profileCard])

  const drawerProfiles = memberProfiles

  const MAX_SHOWN = 9
  const shownMembers = drawerProfiles.slice(0, MAX_SHOWN)
  const { identitiesById } = useChatStore('identitiesById')
  const peer = activeChat.kind === 'dm' ? identitiesById[activeChat.peer_user_id ?? ''] : undefined
  const names = useShownAgentName(shownMembers.map(member => ({ name: member.displayName, createdAt: member.type === 'agent' ? identitiesById[member.id]?.created_at ?? undefined : undefined })))
  const overflow = drawerProfiles.length - MAX_SHOWN

  return (
    <>
      {isGroupChat ? (
        <GroupMembersSection
          chat={activeChat}
          initialPage={initialPage}
          opening={opening}
          snapshot={groupCollabSnapshot}
          settingsState={groupSettings}
          snapshotError={groupCollabError}
          currentUserId={currentUserId}
          onReload={onReloadGroupCollab}
          onClose={onClose}
          onLeaveGroup={onLeaveGroup}
          onDissolveGroup={onDissolveGroup}
          onOpenUserChat={onOpenUserChat}
          onWhisper={onWhisper}
          onSetNotificationLevel={onSetNotificationLevel}
          onTogglePinned={onTogglePinned}
        />
      ) : (
        <>
          {mobile ? <div className="gg-room-section-heading" style={PHONE_FIRST_HEADING}>{t('chatArea.settings.members')}</div> : <DetailsGroupTitle>{t('chatArea.settings.members')}</DetailsGroupTitle>}
          <div className="gg-room-faces">
            {shownMembers.map((m, index) => (
              <div key={m.id} style={{ display: 'flex', flexDirection: 'column', alignItems: mobile ? 'flex-start' : 'center', gap: 4 }}>
                <MemberProfileAvatarButton
                  member={m}
                  testId={AUTOMATION_TEST_IDS.chatDrawerProfileButton}
                  avatarSize="sm"
                  buttonSize={32}
                  profile={{ handle: profileCard, payload: { member: m, preferredSide: 'left' } }}
                />
                <span style={{ fontSize: 'var(--font-caption)', color: mobile ? 'var(--fg)' : COLOR_MUTED, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {shownAs(names[index]!, m.alias)}
                </span>
              </div>
            ))}
            {overflow > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: mobile ? 'flex-start' : 'center', gap: 4 }}>
                <div
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 'var(--radius-circle)',
                    background: 'var(--card)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 'var(--font-caption)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  +{overflow}
                </div>
              </div>
            )}
          </div>
          <PersonAliasRow personId={peer?.type === 'human' ? peer.id : null} mobile={mobile} />
          <div className="mb-4"><GroupAgentFloodSettings key={activeChat.id} chatId={activeChat.id} /></div>
        </>
      )}
      <MemberProfileRoot handle={profileCard}>
        {(profile) => (
          <MemberProfilePopover
            profile={profile}
            onClose={() => profileCard.close()}
            onOpenChat={profile.member.id !== currentUserId && onOpenUserChat ? (target) => {
              profileCard.close()
              onOpenUserChat(target)
            } : undefined}
            onWhisper={onWhisper ? (target) => {
              profileCard.close()
              onWhisper(target)
            } : undefined}
            searchChatId={activeChat.id}
            testId={AUTOMATION_TEST_IDS.chatDrawerProfileMenu}
          />
        )}
      </MemberProfileRoot>
    </>
  )
}
