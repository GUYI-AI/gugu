import { openPhoneSidebarSession } from './phone-sidebar-navigation'
import { useId, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { TopicSummary } from '@gugu/core/shared/types/chat'
import type { MemberProfileCardModel, MemberProfileChatTarget } from '@/components/MemberProfileCard'
import type { MemberProfileOpener } from '@/components/memberProfileModels'
import { Button } from '@/components/ui/Button'
import { useAgentCardMention } from '@/components/chat/agentCardMention'
import { topicBackKey } from '@/components/chat/topicAnchorModels'
import { GroupTopicsRows, TopicAttention } from '@/components/chat/GroupTopicsRows'
import { MenuItem, MenuRow, MenuSeparator } from '@/components/ui/Menu'
import { Popover } from '@/components/ui/Popover'
import { AwaitingNetwork } from '@/components/connection/LinkDown'
import { ArrowLeft, Bot, Hash, PhoneChatChevronUp } from '@/lib/icons'
import { useChatStore } from '@/store/chatContext'
import { useAgentActivityMs } from '@/hooks/useAgentActivityMs'
import { useAgentSessionRow } from '../../components/session-watch/useAgentSessionRow'
import { PhoneComposerControl, PhoneComposerControlRow } from '../composer/PhoneComposerControls'
import { phoneTopicRows, roomAgentEntry, roomAgentsByRecentActivity, roomLineMark, roomTopicsDot } from './room-composer-models'
import { PhoneAgentMenuItem, PhoneMenuRows, PhoneRoomMenu } from './PhoneRoomMenu'
import '@/i18n/registerContactsCatalog'
import '../../components/session-watch/create-controls-catalog'
import './room-composer-catalog'
import { phoneMenuBar } from '../composer/phone-menu-bar'

type PhoneRoomComposerControlsProps = {
  keepVisibleWhileEditing?: boolean
  belowDraft?: boolean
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

function RoomComposerControls({ belowDraft, keepVisibleWhileEditing, chatId, topics, topicsReady, topicRead, current, onPick, members, roster, userId, profileOpener, onOpenAgent }: PhoneRoomComposerControlsProps) {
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
  const menu = phoneMenuBar('room', { topics: true, agents: true })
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
  return <div className="gg-phone-room-controls" data-testid="phone-room-composer-controls">
    <PhoneComposerControlRow keepVisibleWhileEditing={keepVisibleWhileEditing}>
      {menu.includes('topics') && <PhoneRoomMenu belowDraft={belowDraft} open={view === 'topics'} onOpenChange={show('topics')} label={t('topics')}
        control={<PhoneComposerControl label={t('topics')} labelContent={belowDraft ? <Hash aria-hidden /> : null} menuExpanded={view === 'topics'} menuArrow={<RoomMenuArrow expanded={view === 'topics'} />} active={!!current} dot={roomTopicsDot(chatId, rows, chats)} testId="phone-room-topics" />}>
        {topicRead?.failed ? <MenuRow><span role="alert" className="min-w-0 flex-1">{t('common.loadFailed', { ns: 'contacts' })}</span><Button variant="ghost" size="sm" onClick={topicRead.retry}>{t('retry')}</Button></MenuRow>
          : !topicsReady && rows.length === 0 ? <AwaitingNetwork><MenuRow><span role="status">{t('loadingTopics')}</span></MenuRow></AwaitingNetwork> : <GroupTopicsRows topics={rows} currentId={current?.chatId} onOpen={openTopic}
          lead={current && <>
            <MenuItem data-testid="phone-room-main" icon={<ArrowLeft />} mark={<TopicAttention calls={main.calls} unread={main.news} />} onClick={() => onPick(null)}>{tm(topicBackKey(source?.kind))}</MenuItem>
            <MenuSeparator />
          </>} />}
      </PhoneRoomMenu>}
      {menu.includes('agents') && <PhoneRoomMenu belowDraft={belowDraft} open={view === 'agents'} onOpenChange={show('agents')} label={t('agents')}
        control={<PhoneComposerControl label={t('agents')} labelContent={belowDraft ? <Bot aria-hidden /> : null} menuExpanded={view === 'agents'} menuArrow={<RoomMenuArrow expanded={view === 'agents'} />} testId="phone-room-agents" />}>
        <PhoneMenuRows items={roster.ready && !roster.failed ? agents : []} nameOf={agent => agent.displayName}>
          {agent => <RoomAgentRow key={agent.id} profile={agent} userId={userId} openProfile={openProfile} draftChatId={current?.chatId ?? chatId} close={() => setView(null)}
            onOpen={onOpenAgent ? target => { if (!target.session || !openPhoneSidebarSession(target.session.sessionId, `chat:${chatId}`)) onOpenAgent(target) } : undefined} />}
        </PhoneMenuRows>
        {roster.failed ? <MenuRow><span role="alert" className="min-w-0 flex-1">{t('failed')}</span><Button variant="ghost" size="sm" onClick={roster.retry}>{t('retry')}</Button></MenuRow>
          : !roster.ready ? <AwaitingNetwork><MenuRow><span role="status">{t('loading')}</span></MenuRow></AwaitingNetwork>
            : agents.length === 0 && <MenuRow>{t('noAgents')}</MenuRow>}
      </PhoneRoomMenu>}
    </PhoneComposerControlRow>
    <Popover.Trigger handle={profileOpener.handle} id={profileTrigger} nativeButton={false} render={<span hidden />}
      payload={profile ? { member: profile, closeForMention: () => setView(null) } : undefined} />
  </div>
}

/** An agent of the room. A press: your own with a session you can open goes to that session, any other shows its profile
 * card. A long press: the @ goes into the draft of the chat on screen, as a tap on its running pill does, and the menu closes. */
function RoomAgentRow({ profile, userId, openProfile, onOpen, draftChatId, close }: {
  profile: MemberProfileCardModel; userId: string | null
  draftChatId: string; close: () => void
  openProfile: (profile: MemberProfileCardModel) => void
  onOpen?: (target: MemberProfileChatTarget) => void
}) {
  const session = useAgentSessionRow(profile.ownerUserId === userId ? profile.id : null)
  const entry = roomAgentEntry(profile, userId, !!session && !!onOpen)
  const mention = useAgentCardMention(draftChatId, profile.id, close)
  return <PhoneAgentMenuItem name={profile.displayName} seed={profile.id} avatar={profile.avatar} status={profile.agentStatus}
    row={{ 'data-testid': 'phone-room-agent', 'data-agent-id': profile.id, 'data-entry': entry }} onLongPress={mention}
    onClick={() => {
      if (entry === 'session' && session) onOpen?.({ id: profile.id, displayName: profile.displayName, avatar: profile.avatar, email: profile.email, bio: profile.bio ?? null, type: 'agent',
        session: { projectId: session.session.projectId, sessionId: session.session.conversationId } })
      else openProfile(profile)
    }} />
}

function RoomMenuArrow({ expanded }: { expanded: boolean }) {
  return <PhoneChatChevronUp data-phone-menu-direction={expanded ? 'down' : 'up'} aria-hidden />
}
