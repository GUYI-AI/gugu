import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatComposer, MentionItem } from '@gugu/session-ui/react/components'
import { parseGroupFileLink } from '@gugu/core/shared/ui/guguLink'
import { addressedUserIds, buildGroupRosterCandidates, MENTION_ALL_USER_ID, type MentionCandidate } from '@/lib/mention'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { isRoomChat } from '@gugu/core/shared/ui/chatModels'
import { useRoomCollab } from '../../hooks/useRoomCollab'
import { useAgentDisplayStatuses } from '../../hooks/useAgentDisplayStatus'
import { useAgentActivityMs } from '../../hooks/useAgentActivityMs'
import { isMentionQueryActive } from '@/lib/mentionMatch'
import { rankMentionCandidates } from '@/lib/mentionRanking'
import { useProjectGroupMembers } from '@/lib/projectGroupChatsBridge'
import { useContactsStore } from '../../store/contactsContext'
import { useAuth } from '../../store/auth'
import { useChatStore, useChatStoreSelect } from '../../store/chatContext'
import { Avatar } from '../Avatar'
import { createLocalSessionMentionProvider } from '../../session/renderer/lib/chat/local-session-mention-provider'
import { useSessionAgentCreationTools } from '../../session/renderer/lib/chat/use-session-agent-creation-tools'
import { AgentMentionOptionLabel } from './AgentMentionStatusNotice'
import { mentionOptionStatusProps } from './agentMentionStatusModels'
import type { ChatMessageComposerProps } from './chatComposerModels'
import type { MentionTarget } from './useChatDraft'

type MentionTranslation = ReturnType<typeof useTranslation<'messaging'>>['t']
type MentionSearchProps = Pick<ChatMessageComposerProps, 'messages' | 'agentStatuses'> & {
  offered: boolean
  members: MentionCandidate[]
  chatId: string | null | undefined
  currentUserId: string | null
  projectMemberIds: ReturnType<ReturnType<typeof useProjectGroupMembers>['get']>
  replyToMessageId?: string
  activityMs: ReturnType<typeof useAgentActivityMs>
  t: MentionTranslation
}

function groupMentionMembers(
  isGroupChat: boolean,
  groupMembers: NonNullable<ChatMessageComposerProps['groupMembers']>,
  currentUserId: string | null,
  contacts: ReturnType<typeof useContactsStore>['contacts'],
  t: MentionTranslation,
): MentionCandidate[] {
  return isGroupChat ? [
    { id: '__all__', name: t('composer.mentionAll'), type: 'all' },
    ...groupMembers.filter((member) => member.id !== currentUserId).map((member) => ({ ...member, alias: contacts.find((contact) => contact.id === member.id)?.alias })),
  ] : []
}

function searchGroupMentions(query: string, {
  offered, members, chatId, currentUserId, messages, projectMemberIds, replyToMessageId, activityMs, agentStatuses, t,
}: MentionSearchProps): MentionItem[] {
  if (!offered || !isMentionQueryActive(query, members)) return []
  return rankMentionCandidates(members, query, { chatId, currentUserId, messages: messages ?? [], projectMemberIds,
    replyToMessageId, activityMs, now: Date.now() }).map((member): MentionItem => ({
    id: member.type === 'all' ? MENTION_ALL_USER_ID : member.id,
    label: member.name, name: member.name, kind: 'custom', role: member.type === 'all' ? undefined : member.type,
    // The row says what a person is in the UI language (the members panel's「人」), not the raw role value.
    // Agents are left alone: their row already names the owner in the UI language, and a description
    // would turn it into the stacked session row.
    ...(member.type === 'human' ? { description: t('composer.mentionRoleHuman') } : {}),
    optionLabel: <span {...mentionOptionStatusProps(member, agentStatuses ?? {})}><AgentMentionOptionLabel member={member} status={agentStatuses?.[member.id]} /></span>,
  }))
}

function resolveGroupMention(
  target: string,
  label: string,
  t: MentionTranslation,
  decorate: (item: MentionItem) => MentionItem,
): MentionItem | null {
  const file = parseGroupFileLink(target)
  if (file) return { id: target, label: target, name: label, kind: 'file',
    description: file.version === undefined ? label : `${label} (${t('filePill.picked', { version: file.version })})` }
  if (!target.startsWith('aid:')) return null
  return decorate({ id: target, label: target, name: label, role: 'agent', kind: 'custom' })
}

/**
 * The group's @: who can be named in a chat, the editor's suggestion provider over them, their icons, and the pick a
 * suggestion makes. One implementation for every editor that writes into a chat (the composer, a forward's note).
 * `enabled: false` (a whisper, a forward into several chats) offers no one.
 */
export function useGroupMentionProvider({ chatId, isGroupChat, groupMembers, currentUserId, agentStatuses = {}, messages, replyToMessageId, enabled = true }: {
  chatId: string | null | undefined
  isGroupChat: boolean
  groupMembers: NonNullable<ChatMessageComposerProps['groupMembers']>
  currentUserId: string | null
  agentStatuses?: ChatMessageComposerProps['agentStatuses']
  messages?: ChatMessageComposerProps['messages']
  replyToMessageId?: string
  enabled?: boolean
}) {
  const { t } = useTranslation('messaging')
  const { contacts } = useContactsStore()
  const groupAvatarUrl = useChatStoreSelect((store) => store.chats.find((chat) => chat.id === chatId)?.avatar ?? null)
  const sourceChatId = useChatStoreSelect((store) => store.chats.find((chat) => chat.id === chatId)?.source_chat_id ?? null)
  const projectMembers = useProjectGroupMembers()
  const projectMemberIds = projectMembers.get(sourceChatId ?? chatId ?? '')
  const identitiesById = useChatStoreSelect((store) => store.identitiesById)
  const agentIds = useMemo(() => groupMembers.filter((member) => member.type === 'agent').map((member) => member.id), [groupMembers])
  const activityMs = useAgentActivityMs(agentIds, identitiesById)
  const members = useMemo(
    () => groupMentionMembers(isGroupChat, groupMembers, currentUserId, contacts, t),
    [isGroupChat, groupMembers, currentUserId, contacts, t],
  )
  const { byEngine, renderMentionIcon: renderSessionMentionIcon } = useSessionAgentCreationTools()
  const renderMentionIcon = useCallback<NonNullable<Parameters<typeof ChatComposer>[0]['renderMentionIcon']>>((attrs) => {
    if (attrs.id === MENTION_ALL_USER_ID) return <Avatar name={attrs.name ?? attrs.label} size={14} variant="group" seed={chatId ?? undefined} avatarUrl={groupAvatarUrl} />
    return renderSessionMentionIcon(attrs)
  }, [chatId, groupAvatarUrl, renderSessionMentionIcon])
  const localProvider = useMemo(() => createLocalSessionMentionProvider({ creationToolsByEngine: byEngine }), [byEngine])
  const decorate = useCallback((item: MentionItem): MentionItem => ({ ...item,
    annotation: isGroupChat && !members.some((member) => `aid:${member.id}` === item.label) ? t('composer.notInGroup') : item.annotation,
  }), [isGroupChat, members, t])
  const offered = isGroupChat && enabled
  const mentionProvider = useMemo(() => ({
    allowSpaces: true,
    emptyLabel: offered ? t('composer.mentionNoMatch') : undefined,
    isQueryActive: (query: string) => offered && isMentionQueryActive(query, members),
    async search(query: string) {
      return searchGroupMentions(query, {
        offered, members, chatId, currentUserId, messages, projectMemberIds, replyToMessageId, activityMs, agentStatuses, t,
      })
    },
    resolve(target: string, label: string): MentionItem | null {
      return resolveGroupMention(target, label, t, decorate)
    },
    async resolveSession(id: string) {
      const item = await localProvider.resolveSession(id)
      return item ? decorate(item) : null
    },
  }), [offered, members, agentStatuses, decorate, localProvider, t, chatId, currentUserId, messages, projectMemberIds, replyToMessageId, activityMs])
  /** The pick a chosen suggestion makes, or null when it is not a member. */
  const pickOf = useCallback((item: MentionItem): MentionTarget | null => {
    const member = members.find((candidate) => candidate.id === item.id || `aid:${candidate.id}` === item.label)
    if (!member) return null
    return { userId: member.type === 'all' ? MENTION_ALL_USER_ID : member.id, displayName: member.name }
  }, [members])
  return { members, mentionProvider, renderMentionIcon, pickOf }
}

/**
 * Who is in a chat, read from the group roster replica (the one the open chat's @ reads): every member a room has, as
 * mention candidates. Not a room (a DM, an agent chat): no one; the caller knows the peer. One roster for every place
 * that offers a chat's people: a note's @ into another chat, the search panel's `from:`.
 * `identitiesById` is the caller's view of the one identity cache (the chat page's store, or the session page's identity
 * directory bridge): a member without a name there is not offered (buildGroupRosterCandidates).
 */
export function useChatRoster(chatId: string | null | undefined, kind: string | null | undefined, identitiesById: Parameters<typeof buildGroupRosterCandidates>[1]) {
  const room = !!chatId && !!kind && isRoomChat(kind as ChatItem['kind'])
  const { snapshot } = useRoomCollab(room ? chatId : null, kind === 'topic' ? 'topic' : 'group')
  const members = useMemo(() => snapshot ? buildGroupRosterCandidates(snapshot, identitiesById) : [], [snapshot, identitiesById])
  return { snapshot, members }
}

/**
 * A note into a chat that is not the one on screen (a forward's, a selection's Send): the group composer's @ over that
 * chat's members (the same roster replica the open chat reads), and whom its words address. Not a room: no one.
 */
export function useChatNote(chat: ChatItem | null) {
  const { user } = useAuth()
  const [picks, setPicks] = useState<MentionTarget[]>([])
  const room = !!chat && isRoomChat(chat.kind)
  const { identitiesById } = useChatStore('identitiesById')
  const { snapshot, members: groupMembers } = useChatRoster(chat?.id, chat?.kind, identitiesById)
  const agentStatuses = useAgentDisplayStatuses(useMemo(() => snapshot?.agents.map((agent) => agent.id) ?? [], [snapshot?.agents]))
  const { members, mentionProvider, renderMentionIcon, pickOf } = useGroupMentionProvider({ chatId: room ? chat.id : null, isGroupChat: room, groupMembers, currentUserId: user?.id ?? null, agentStatuses })
  const onMentionInsert = useCallback((item: MentionItem) => {
    const pick = pickOf(item)
    if (pick) setPicks((current) => current.some((existing) => existing.userId === pick.userId) ? current : [...current, pick])
  }, [pickOf])
  const addressed = useCallback((text: string) => room ? addressedUserIds(text, picks, members) : [], [room, picks, members])
  return { mentionProvider, renderMentionIcon, onMentionInsert, addressed }
}
