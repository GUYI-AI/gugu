import { memberShownName } from '@/components/memberProfileModels'
import { openPhoneSidebarSession } from './phone-sidebar-navigation'
import { useId, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { ChatItem, TopicSummary } from '@gugu/core/shared/types/chat'
import type { MemberProfileCardModel, MemberProfileChatTarget } from '@/components/MemberProfileCard'
import type { MemberProfileOpener } from '@/components/memberProfileModels'
import { useAgentCardMention } from '@/components/chat/agentCardMention'
import { topicBackKey } from '@/components/chat/topicAnchorModels'
import { GroupTopicsRows, TopicAttention } from '@/components/chat/GroupTopicsRows'
import { MenuItem, MenuSeparator } from '@/components/ui/Menu'
import { Popover } from '@/components/ui/Popover'
import { ArrowLeft } from '@/lib/icons'
import { PhoneTopicsGlyph, PhoneAgentsGlyph } from '../composer/PhoneSessionGlyphs'
import { useChatStore } from '@/store/chatContext'
import { useAgentActivityMs } from '@/hooks/useAgentActivityMs'
import { useAgentWaitLabel } from '@/hooks/useAgentDisplayStatus'
import { useAgentSessionRow } from '../../components/session-watch/useAgentSessionRow'
import { PhoneComposerControl, PhoneComposerControlRow } from '../composer/PhoneComposerControls'
import { phoneTopicRows, roomAgentEntry, roomAgentsByRecentActivity, roomLineMark, roomTopicsMark } from './room-composer-models'
import { PhoneAgentRow, PhoneAgentRows } from './PhoneAgentRow'
import { PhoneMenuList, PhoneMenuState, PhoneRoomMenu } from './PhoneRoomMenu'
import '@/i18n/registerContactsCatalog'
import '../../components/session-watch/create-controls-catalog'
import './room-composer-catalog'
import { phoneMenuBar } from '../composer/phone-menu-bar'

type PhoneRoomComposerControlsProps = {
  inHeader?: boolean
  onCreateAgent?: () => void
  chatId: string
  topics: readonly TopicSummary[]
  topicsReady: boolean
  topicRead?: { failed: boolean; retry: () => void }
  current: { chatId: string; name: string } | null
  onPick: (topic: TopicSummary | null) => void
  members: readonly MemberProfileCardModel[]
  roster: { ready: boolean; failed: boolean; retry: () => void }
  userId: string | null
  profileOpener: MemberProfileOpener
  onOpenAgent?: (target: MemberProfileChatTarget) => void
}

export function PhoneRoomComposerControls(props: PhoneRoomComposerControlsProps) {
  return <RoomComposerControls key={`${props.chatId}:${props.current?.chatId ?? ''}`} {...props} />
}

function RoomComposerControls({ inHeader, onCreateAgent, chatId, topics, topicsReady, topicRead, current, onPick, members, roster, userId, profileOpener, onOpenAgent }: PhoneRoomComposerControlsProps) {
  const { t } = useTranslation('mobileRoomControls')
  const { t: tm } = useTranslation('messaging')
  const { chats, identitiesById } = useChatStore('chats', 'identitiesById')
  const [view, setView] = useState<'topics' | 'agents' | null>(null)
  const show = (which: 'topics' | 'agents') => (open: boolean) => setView(shown => open ? which : shown === which ? null : shown)
  const rows = phoneTopicRows(topics, chats)
  const source = chats.find(chat => chat.id === chatId)
  const main = roomLineMark(source)
  const roomAgents = members.filter(member => member.type === 'agent' && member.membership !== 'former')
  const activityMs = useAgentActivityMs(roomAgents.map(agent => agent.id), identitiesById)
  const agents = roomAgentsByRecentActivity(roomAgents, activityMs)
  const menu = phoneMenuBar('room', { topics: !(inHeader && current), agents: true })
  // The profile card is the host's one card; its Trigger here outlives the menu row that asked for it.
  const profileTrigger = useId()
  const [profile, setProfile] = useState<MemberProfileCardModel | null>(null)
  const openProfile = (member: MemberProfileCardModel) => {
    flushSync(() => { setProfile(member); setView(null) })
    profileOpener.handle.open(profileTrigger)
  }
  const openTopic = (id: string) => {
    const topic = topics.find(one => one.chat_id === id)
    if (topic && id !== current?.chatId) onPick(topic)
  }
  const controls = <>
      {menu.includes('topics') && <PhoneRoomMenu open={view === 'topics'} onOpenChange={show('topics')} label={t('topics')}
        control={<PhoneComposerControl inHeader={inHeader} label={t('topics')} icon={<PhoneTopicsGlyph />} menuExpanded={view === 'topics'} active={!!current} mark={roomTopicsMark(chatId, rows, chats)} testId="phone-room-topics" />}>
        {topicRead?.failed ? <PhoneMenuState kind="failed" title={t('topicsFailed')} onRetry={topicRead.retry} />
          : !topicsReady && rows.length === 0 ? <PhoneMenuState kind="loading" title={t('loadingTopics')} /> : <GroupTopicsRows topics={rows} currentId={current?.chatId} onOpen={openTopic} list={PhoneMenuList}
          empty={<PhoneMenuState kind="empty" title={tm('history.empty.topics')} hint={tm('topic.menu.emptyHint')} />}
          lead={current && <>
            <MenuItem data-testid="phone-room-main" className="gg-phone-room-menu-back" icon={<ArrowLeft />} mark={<TopicAttention calls={main.calls} unread={main.news} marked={source?.marked_unread} />} onClick={() => onPick(null)}>{tm(topicBackKey(source?.kind))}</MenuItem>
            <MenuSeparator />
          </>} />}
      </PhoneRoomMenu>}
      {menu.includes('agents') && <PhoneRoomMenu onCreateAgent={onCreateAgent} open={view === 'agents'} onOpenChange={show('agents')} label={t('agents')} count={roster.ready && !roster.failed ? agents.length : undefined}
        control={<PhoneComposerControl inHeader={inHeader} label={t('agents')} icon={<PhoneAgentsGlyph />} menuExpanded={view === 'agents'} testId="phone-room-agents" />}>
        {roster.failed ? <PhoneMenuState kind="failed" title={t('failed')} onRetry={roster.retry} />
          : !roster.ready ? <PhoneMenuState kind="loading" title={t('loading')} />
          : agents.length === 0 ? <PhoneMenuState kind="empty" title={t('noAgents')} />
          : <PhoneAgentRows items={agents} agentUserIdOf={agent => agent.id} nameOf={memberShownName}>
          {(agent, chat) => <RoomAgentRow key={agent.id} profile={agent} chat={chat} userId={userId} openProfile={openProfile} draftChatId={current?.chatId ?? chatId} close={() => setView(null)} reopen={() => setView('agents')}
            onOpen={onOpenAgent ? target => { if (!target.session || !openPhoneSidebarSession(target.session.sessionId, `chat:${chatId}`)) onOpenAgent(target) } : undefined} />}
        </PhoneAgentRows>}
      </PhoneRoomMenu>}
  </>
  return <div className="gg-phone-room-controls" data-testid="phone-room-composer-controls">
    {inHeader ? controls : <PhoneComposerControlRow hideWithKeyboard>{controls}</PhoneComposerControlRow>}
    <Popover.Trigger handle={profileOpener.handle} id={profileTrigger} nativeButton={false} render={<span hidden />}
      payload={profile ? { member: profile, closeForMention: () => setView(null) } : undefined} />
  </div>
}

/** An agent of the room. A press: your own with a session you can open goes to that session, any other shows its profile
 * card. A long press: its menu (PhoneAgentRow); 提及 puts the @ into the draft of the chat on screen and closes the drawer. */
function RoomAgentRow({ profile, chat, userId, openProfile, onOpen, draftChatId, close, reopen }: {
  profile: MemberProfileCardModel; chat: ChatItem | undefined; userId: string | null
  draftChatId: string; close: () => void; reopen: () => void
  openProfile: (profile: MemberProfileCardModel) => void
  onOpen?: (target: MemberProfileChatTarget) => void
}) {
  const session = useAgentSessionRow(profile.ownerUserId === userId ? profile.id : null)
  const entry = roomAgentEntry(profile, userId, !!session && !!onOpen)
  const mention = useAgentCardMention(draftChatId, profile.id, close)
  const waitsFor = useAgentWaitLabel(profile.id)
  return <PhoneAgentRow agentUserId={profile.id} chat={chat} mine={!!userId && profile.ownerUserId === userId} mention={mention}
    onArchive={archive => { close(); void archive().finally(reopen) }} name={memberShownName(profile)} seed={profile.id} avatar={profile.avatar} status={profile.agentStatus} waitsFor={waitsFor}
    row={{ 'data-testid': 'phone-room-agent', 'data-agent-id': profile.id, 'data-entry': entry }}
    onClick={() => {
      if (entry === 'session' && session) onOpen?.({ id: profile.id, displayName: profile.displayName, avatar: profile.avatar, email: profile.email, bio: profile.bio ?? null, type: 'agent',
        session: { projectId: session.session.projectId, sessionId: session.session.conversationId } })
      else openProfile(profile)
    }} />
}
