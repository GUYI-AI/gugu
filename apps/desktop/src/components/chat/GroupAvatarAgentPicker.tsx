import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { prependMentions } from '@gugu/core/shared/prependMentions'
import { pickSections } from '@/lib/pick/pickSections'
import { useChatStore } from '@/store/chatContext'
import { ChatPickSheet } from './ChatPickSheet'
import { personPickRow } from './forwardMessageUtils'

/**
 * Whose Agent draws the group's picture. A press is the whole request: it goes to the chat as the person's own message,
 * `@` the Agent, and the Agent's work and answer show there.
 */
export function GroupAvatarAgentPicker({ chatId, agents, onSent, onClose }: {
  chatId: string
  agents: readonly { id: string; display_name: string; alias?: string | null; avatar?: string | null }[]
  onSent: () => void
  onClose: () => void
}) {
  const { t } = useTranslation('messaging')
  const { sendMessageToChat } = useChatStore('sendMessageToChat')
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const items = agents.map((agent) => ({
    ...personPickRow({ id: agent.id, name: agent.alias || agent.display_name, avatar: agent.avatar, isAgent: true }),
    also: [agent.display_name],
  }))
  const ask = async (id: string) => {
    const agent = agents.find((one) => one.id === id)
    if (!agent || sending) return
    setSending(true)
    setError(null)
    const text = prependMentions([`@${agent.display_name}`], t('group.settings.avatarEditor.ask'))
    // The outbox rejects when it cannot keep the message at all; that is a failed send like any other.
    if (await sendMessageToChat(chatId, text, { toUserIds: [agent.id] }).catch(() => undefined)) onSent()
    else {
      setError(t('outbox.sendFailed'))
      setSending(false)
    }
  }
  return <ChatPickSheet
    single
    testId="group-avatar-agents"
    title={t('dispatchPick.chooseAgent')}
    onClose={onClose}
    sections={pickSections([{ id: 'agents', items }], query)}
    selected={new Set()}
    onToggle={(id) => void ask(id)}
    query={query}
    onQuery={setQuery}
    placeholder={t('dispatchPick.searchAgents')}
    empty={t('dispatchPick.empty')}
    actionLabel=""
    onAction={() => {}}
    error={error}
  />
}
