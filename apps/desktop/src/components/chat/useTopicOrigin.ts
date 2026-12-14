import { useEffect, useState } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { readAuthorizedMessageById } from '@/lib/chat'
import { visibleMessageRows } from '@/lib/messageIngest'
import { readDisplayIdentities } from '@/lib/identityReadAdapter'
import { subscribeMessageGone } from '@/lib/messageGone'
import { subscribeRosterChanges } from '@/lib/rosterChanges'
import { subscribeRoomChanges } from '@/lib/roomChanges'
import { rendererLogger } from '@/lib/log'
import { link } from '@/lib/connection/link'

type Origin = { message: MessageItem; author: string | null }

/** An attributed reference, not a timeline entry: no ingestion, receipt, notification or persisted preview. */
export function useTopicOrigin(topicId: string | undefined, sourceChatId: string | null | undefined,
  sourceMessageId: string | null | undefined, accountId: string | null): Origin | null {
  const key = topicId && sourceChatId && sourceMessageId && accountId
    ? JSON.stringify([topicId, sourceChatId, sourceMessageId, accountId]) : null
  const [shown, setShown] = useState<{ key: string; origin: Origin } | null>(null)
  useEffect(() => {
    setShown(null)
    if (!key || !sourceChatId || !sourceMessageId || !accountId) return
    let pending: AbortController | null = null
    const refresh = () => {
      pending?.abort()
      setShown(null)
      if (link.state() === 'down' || document.visibilityState === 'hidden') return
      const request = new AbortController()
      pending = request
      void readAuthorizedMessageById(sourceMessageId, accountId, request.signal).then(async message => {
        if (request.signal.aborted || !message || message.id !== sourceMessageId || message.chat_id !== sourceChatId
          || message.retracted_at || message.is_whisper || message.unreadable) return
        const [visible] = await visibleMessageRows(accountId, [message])
        if (!visible || request.signal.aborted) return
        const author = message.sender_user_id ? (await readDisplayIdentities([message.sender_user_id], request.signal))[0]?.display_name : message.via_webhook_name
        if (!request.signal.aborted) setShown({ key, origin: { message, author: author ?? null } })
      }).catch((error: unknown) => {
        if (!request.signal.aborted) rendererLogger('chat/topic-origin').warn({ error, sourceChatId }, 'topic origin read failed')
      })
    }
    const contains = (id: string) => id === sourceChatId || id === topicId
    const stopGone = subscribeMessageGone((id, _seq, local) => {
      if (id === sourceChatId && (!local || (local.accountId === accountId && local.messageId === sourceMessageId))) refresh()
    })
    const stopRoster = subscribeRosterChanges((viewer, changes) => {
      if (viewer === accountId && changes.some(change => contains(change.chatId))) refresh()
    })
    const stopSettings = subscribeRoomChanges((viewer, id, kind) => {
      if (viewer === accountId && contains(id) && kind === 'settings') refresh()
    })
    const stopLink = link.onChange(refresh)
    document.addEventListener('visibilitychange', refresh)
    refresh()
    return () => {
      pending?.abort()
      stopGone()
      stopRoster()
      stopSettings()
      stopLink()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [key, sourceChatId, sourceMessageId, accountId, topicId])
  return shown && shown.key === key ? shown.origin : null
}
