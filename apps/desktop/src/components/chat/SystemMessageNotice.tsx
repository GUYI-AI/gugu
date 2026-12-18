import { useTranslation } from 'react-i18next'
import { isPendingDelivery, parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { systemNoticeText, topicOpenedParts } from '@/lib/systemNoticeText'
import { MessageSendStatus } from './MessageSendStatus'
import { InlineAction } from '../settings/addServer/InlineAction'
import './system-message-notice.css'

type NoticeMessage = Pick<MessageItem, 'id' | 'content' | 'content_type' | 'sender_user_id' | 'client_message_id' | 'local_send_state' | 'local_send_error' | 'local_send_retryable'>

/** A system row that is nobody's message. A failure row is its Agent's message (MessageBubble); a pending one is not drawn. */
export function SystemMessageNotice({ message, onOpenTopic }: { message: NoticeMessage; onOpenTopic?: (topicChatId: string) => void }) {
  useTranslation('messaging') // The row is said in the reader's language (systemNoticeText): switching it redraws the row.
  const notice = parseSystemNotice(message)
  if (isPendingDelivery(message)) return null
  // The marker supplies the topic's identity even if the topic is renamed or deleted.
  const topic = notice?.kind === 'topic-opened' && onOpenTopic ? topicOpenedParts(message.content ?? '') : null
  if (notice?.kind === 'topic-opened' && onOpenTopic && topic) {
    return <div className="system-message-notice"><span data-pane-opener="">{topic.lead}<InlineAction testId="topic-opened-link" onClick={() => onOpenTopic(notice.topicChatId)}>{topic.name}</InlineAction></span></div>
  }
  return <div className="system-message-notice"><span>{systemNoticeText(notice, message.content ?? '')}</span>
    {message.local_send_state && <MessageSendStatus state={message.local_send_state} messageId={message.id} reason={message.local_send_error} retryable={message.local_send_retryable} />}
  </div>
}
