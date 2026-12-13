import { useGroupDetailsEntryHintCompletion } from '@/lib/messages/groupDetailsEntryHint'
import { useEffect, useState } from 'react'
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
import { ChatManagementActions } from './ChatManagementActions'
import { SettingsPageHead } from './groupSettingsUi'
import { settingsDangerRowStyle } from './groupSettingsStyles'
import { useCloseTopic } from './useCloseTopic'
import { ChatDetailsQuickActions } from './ChatDetailsQuickActions'
import { AgentDmWebhookPages } from './AgentDmWebhookPages'
import { DmWebhookEntry } from './DmWebhookEntry'
import { ownAgentPeer } from './dmWebhookPeer'
import { DetailsGroupTitle, DetailsPage } from '../details/DetailsParts'
import { TopicDetailsMain } from './TopicDetailsMain'
import { COLOR_MUTED } from './chatPresentation'
import { useRoomCollab } from '../../hooks/useRoomCollab'

// 从 ChatAreaPanel 拆出来的(那份文件行数冻结,#7199 给它加「吃一个会话 id」时腾的位置)。
// 群信息 / 会话信息(owner 10-26):成员、公告、设置合成一枚页签(chat-info),桌面在对话旁边、手机是整页。
// 页签本身就是标题和 ×:桌面上一级页不画页头,手机左上返回 = 关掉这一页。
type ChatSettingsPanelProps = ChatRightPanelBodyProps & { mobile?: boolean; visible?: boolean }

export function ChatSettingsPanel({ mobile = false, visible = true, ...body }: ChatSettingsPanelProps) {
  const { activeChat, onClose } = body
  useGroupDetailsEntryHintCompletion(visible && activeChat.kind === 'group')
  const { t } = useTranslation('messaging')
  // A private chat with one's own agent takes webhooks as a group does; its list opens in place of these details.
  const [webhooksFor, setWebhooksFor] = useState<string | null>(null)
  const ownAgent = ownAgentPeer(activeChat, body.memberProfiles, body.currentUserId)
  if (ownAgent && webhooksFor === activeChat.id) return (
    <DetailsPage testId="chat-settings-panel">
      <AgentDmWebhookPages key={activeChat.id} chatId={activeChat.id} agentName={ownAgent.displayName} onBack={() => setWebhooksFor(null)} />
    </DetailsPage>
  )
  const webhookEntry = ownAgent && <DmWebhookEntry chatId={activeChat.id} onOpen={() => setWebhooksFor(activeChat.id)} />
  // A topic is a main conversation of its own: its info page is its members (from its source line's roster).
  if (activeChat.kind === 'topic' && activeChat.source_chat_id) {
    const sourceChatId = activeChat.source_chat_id
    const members = (back: () => void) => <TopicMembers key={activeChat.id} topic={activeChat} sourceChatId={sourceChatId} onClose={back} mobile={mobile} onWhisper={body.onWhisper} onOpenUserChat={body.onOpenUserChat} />
    // 第 16 版:桌面上是话题的「详情」(成员页从它的成员块进);手机照旧直接是成员页。
    if (mobile) return members(onClose)
    return <TopicDetailsMain key={activeChat.id} chat={activeChat} currentUserId={body.currentUserId}
      onSetNotificationLevel={body.onSetNotificationLevel} onTogglePinned={body.onTogglePinned} membersPage={members} />
  }
  // 桌面上私聊的「详情」和群、话题是同一张页(DetailsPage 的边距和部件);手机照旧是带页头的整页。
  if (!mobile && activeChat.kind !== 'group') return (
    <DetailsPage testId="chat-settings-panel">
      <ChatDetailsQuickActions chatId={activeChat.id} kind={activeChat.kind} />
      <ChatRightPanelBody {...body} details />
      {webhookEntry}
    </DetailsPage>
  )
  return (
    <div data-testid="chat-settings-panel" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {activeChat.kind === 'group' || !mobile ? null : <SettingsPageHead title={t('chatArea.settings.conversation')} onClose={onClose} mobile />}
      <ChatRightPanelBody {...body} />
      {webhookEntry}
    </div>
  )
}

function TopicMembers({ topic, sourceChatId, onClose, mobile, onWhisper, onOpenUserChat }: Pick<ChatRightPanelBodyProps, 'onWhisper' | 'onOpenUserChat'> & { topic: ChatItem; sourceChatId: string; onClose: () => void; mobile: boolean }) {
  const { t } = useTranslation('messaging')
  const closeTopic = useCloseTopic()
  const { snapshot, error, reload, authorityRevision } = useRoomCollab(topic.id, 'topic', sourceChatId)
  const { user } = useAuth()
  const settings = useGroupChatSettings(topic.id, snapshot ? groupRoleRevision(snapshot, user?.id) : undefined, authorityRevision)
  return <div data-testid="chat-settings-panel" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <MemberListPanel chatId={topic.id} chatKind="topic" topic={topic} chatName={topic.name ?? ''}
      snapshot={snapshot} error={error} onReload={reload} settingsState={settings} onWhisper={onWhisper} onOpenUserChat={onOpenUserChat}
      head={(title, action) => <SettingsPageHead title={title} action={action} mobile={mobile} onClose={mobile ? onClose : undefined} />} />
    {settings.settings?.can_archive_topic ? <div className="px-3 pb-4"><div role="button" data-testid="topic-settings-delete" style={settingsDangerRowStyle} onClick={() => closeTopic(topic.id, topic.name ?? '', onClose)}>{t('chatList.deleteTopic')}</div></div> : null}
  </div>
}

interface ChatRightPanelBodyProps {
  activeChat: ChatItem
  /** Drawn inside the desktop 详情 page (DetailsPage): its parts and margins, ❌ the drawer's own. */
  details?: boolean
  /** Where it opens (the members' button: their list); nothing goes back past it. */
  initialPage?: OpenablePage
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
function ChatRightPanelBody({ activeChat, details = false, initialPage, onClose, onSetNotificationLevel, onTogglePinned, memberProfiles, currentUserId, onOpenUserChat, onWhisper, groupSettings, groupCollabSnapshot, groupCollabError, onReloadGroupCollab, onLeaveGroup, onDissolveGroup }: ChatRightPanelBodyProps) {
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
  const names = useShownAgentName(shownMembers.map(member => ({ name: member.displayName, createdAt: member.type === 'agent' ? identitiesById[member.id]?.created_at ?? undefined : undefined })))
  const overflow = drawerProfiles.length - MAX_SHOWN

  return (
    <>
      {isGroupChat ? (
        <GroupMembersSection
          chat={activeChat}
          initialPage={initialPage}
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
          {details ? <DetailsGroupTitle>{t('chatArea.settings.members')}</DetailsGroupTitle>
            : <div style={{ fontSize: 'var(--font-caption)', lineHeight: 'var(--lh-caption)', fontWeight: 'var(--font-weight-medium)', color: 'var(--muted-fg)', padding: '12px 14px 6px', userSelect: 'none' }}>{t('chatArea.settings.members')}</div>}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', padding: details ? '0 4px 16px' : '0 14px 10px' }}>
            {shownMembers.map((m, index) => (
              <div key={m.id} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '3px' }}>
                <MemberProfileAvatarButton
                  member={m}
                  testId={AUTOMATION_TEST_IDS.chatDrawerProfileButton}
                  avatarSize="sm"
                  buttonSize={38}
                  profile={{ handle: profileCard, payload: { member: m, preferredSide: 'left' } }}
                />
                <span style={{ fontSize: '10px', color: COLOR_MUTED, maxWidth: '36px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {names[index]}
                </span>
              </div>
            ))}
            {overflow > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '3px' }}>
                <div
                  style={{
                    width: '36px',
                    height: '36px',
                    borderRadius: 'var(--radius-document)',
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
          {details ? null : <div style={{ height: '1px', background: 'var(--border-color)', flexShrink: 0, margin: '4px 0' }} />}
          <div className={details ? 'px-1' : 'px-3'}><GroupAgentFloodSettings key={activeChat.id} chatId={activeChat.id} /></div>
          {details ? <DetailsGroupTitle>{t('group.settings.sectionChat')}</DetailsGroupTitle> : null}
          <ChatManagementActions
            activeChat={activeChat}
            appearance={details ? 'details' : undefined}
            onSetNotificationLevel={onSetNotificationLevel}
            onTogglePinned={onTogglePinned}
          />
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
