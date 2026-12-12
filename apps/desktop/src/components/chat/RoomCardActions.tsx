import { useRosters } from '@/lib/rosterChanges'
import { cloneElement, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { useChatStore } from '@/store/chatContext'
import { useAuth } from '@/store/auth'
import { withSourceLineCandidates } from '@/lib/mention'
import { messageForUser } from '@/lib/userFacingError'
import { ChatPickSheet } from './ChatPickSheet'
import { personPickRow } from './forwardMessageUtils'
import { pickSections } from '@/lib/pick/pickSections'
import { AddTrigger } from './GroupAddMenu'
import { AwaitingNetwork } from '@/components/connection/LinkDown'

type CardSheetProps = { chat: ChatItem; onClose: () => void }

/** An addressed message brings source members into a topic. Group invitations have a separate acceptance flow. */
export function TopicInviteSheet({ chat, onClose }: CardSheetProps) {
  const { t } = useTranslation('messaging')
  const { identitiesById, sendMessageToChat } = useChatStore('identitiesById', 'sendMessageToChat')
  const rosterIds = useRosters(chat.source_chat_id ? [chat.source_chat_id, chat.id] : [chat.id])
  const { user } = useAuth()
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sourceIds = chat.source_chat_id ? rosterIds[chat.source_chat_id] : undefined
  const topicIds = rosterIds[chat.id]
  const topicMembers = new Set(topicIds)
  const eligible = withSourceLineCandidates([], sourceIds, identitiesById)
    .filter((person) => person.id !== user?.id && !topicMembers.has(person.id))
  const selected = new Set(picked.filter((id) => eligible.some((person) => person.id === id)))
  const search = query.trim().toLocaleLowerCase()
  const rows = eligible.filter((person) => person.name.toLocaleLowerCase().includes(search)).map((person) => personPickRow({ id: person.id, name: person.name, avatar: identitiesById[person.id]?.avatar, isAgent: person.type === 'agent' }))
  const invite = async () => {
    if (sending || !selected.size) return
    setSending(true)
    setError(null)
    try {
      const id = await sendMessageToChat(chat.id, t('topic.invitationText'), { toUserIds: [...selected] })
      if (!id) throw new Error(t('outbox.sendFailed'))
      onClose()
    } catch (cause) {
      setError(messageForUser(cause))
    } finally {
      setSending(false)
    }
  }
  const loaded = !!sourceIds && !!topicIds
  return <ChatPickSheet title={t('topic.inviteTitle')} testId="topic-invite-picker" onClose={() => { if (!sending) onClose() }}
    sections={pickSections([{ id: 'people', items: rows }])} selected={selected} onToggle={(id) => setPicked((ids) => ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id])}
    query={query} onQuery={setQuery} placeholder={t('group.memberList.search')}
    empty={!loaded ? <AwaitingNetwork>{t('common.loading')}</AwaitingNetwork> : query ? t('group.memberList.noMatches', { query }) : t('topic.noInviteCandidates')}
    actionLabel={t('topic.sendInvitation')} actionDisabled={!loaded || sending || !selected.size} onAction={() => void invite()} error={error} />
}

/**
 * A topic's 「+」 where a group draws its add menu (the details members block, the members page's title): the group's button
 * (AddTrigger), opening the topic's picker, as the title card's 「+」 does. Drawn for whoever has a seat in the source line.
 */
export function TopicAddButton({ chat, canAdd, labeled, size }: { chat: ChatItem; canAdd: boolean; labeled?: boolean; size?: 'sm' | 'md' }) {
  const [inviting, setInviting] = useState(false)
  if (!canAdd) return null
  return <>
    <AddTrigger labeled={labeled} size={size}
      render={(button) => cloneElement(button as ReactElement<{ onClick?: () => void; 'data-testid'?: string }>, { onClick: () => setInviting(true), 'data-testid': 'topic-add-members' })} />
    {inviting && <TopicInviteSheet key={chat.id} chat={chat} onClose={() => setInviting(false)} />}
  </>
}
