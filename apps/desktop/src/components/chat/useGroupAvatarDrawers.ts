import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { prependMentions } from '@gugu/core/shared/prependMentions'
import { useAgentDisplayStatuses } from '@/hooks/useAgentDisplayStatus'
import { useOwnedAgents } from '@/hooks/useOwnedAgents'
import { useRosters } from '@/lib/rosterChanges'
import { useChatStore } from '@/store/chatContext'

export type Drawer = { id: string; display_name: string; alias?: string | null; avatar?: string | null }

const AWAY = new Set(['offline', 'archived', 'removed'])

/**
 * One's own Agents seated in this group, the one to ask first: whoever spoke here latest (as far as this chat's loaded
 * messages go, else the Agent order), with those that cannot answer now at the end.
 */
export function useGroupAvatarDrawers(chatId: string) {
  const { messages } = useChatStore('messages')
  const members = useRosters([chatId])[chatId]
  const seated = useOwnedAgents().filter((agent) => members?.includes(agent.id))
  const status = useAgentDisplayStatuses(seated.map((agent) => agent.id))
  const spokeAt = new Map<string, number>()
  for (const message of messages) {
    if (message.chat_id !== chatId || !message.sender_user_id || message.retracted_at || message.content_type === 'system') continue
    const at = Date.parse(message.created_at)
    if (at > (spokeAt.get(message.sender_user_id) ?? 0)) spokeAt.set(message.sender_user_id, at)
  }
  const away = (id: string) => Number(AWAY.has(status[id] ?? ''))
  return seated.sort((a, b) => away(a.id) - away(b.id) || (spokeAt.get(b.id) ?? 0) - (spokeAt.get(a.id) ?? 0))
}

/**
 * A press is the whole request: it goes to the chat as the person's own message, `@` the Agent, and the Agent's work and
 * answer show there.
 */
export function useAskForGroupAvatar(chatId: string, onSent: () => void) {
  const { t } = useTranslation('messaging')
  const { sendMessageToChat } = useChatStore('sendMessageToChat')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const ask = async (agent: Drawer) => {
    if (sending) return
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
  return { ask, error, sending }
}
