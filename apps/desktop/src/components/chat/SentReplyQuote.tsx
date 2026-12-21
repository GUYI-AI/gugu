import { useTranslation } from 'react-i18next'
import { readAuthorizedMessageById } from '@/lib/chat'
import { followLink } from '@/lib/guguLinks'
import { visibleMessageRows } from '@/lib/messageIngest'
import { replica } from '@/lib/replica'
import { messageForUser } from '@/lib/userFacingError'
import { useChatStoreSelect } from '@/store/chatContext'
import { OneLineQuote } from './OneLineQuote'
import { quoteLineText } from './quoteLineText'
import { useAccountRead } from './useMessageReference'

type Sent = { chatId: string; messageId: string }

// The receipt identifies the sent row. Only that row knows which original a #seq or short id resolved to.
export async function readSentReply(owner: string, { chatId, messageId }: Sent, signal: AbortSignal) {
  const row = await readAuthorizedMessageById(messageId, owner, signal)
  if (!row || row.chat_id !== chatId || row.id !== messageId || row.retracted_at || row.unreadable) return null
  const id = row.reply_to_message_id
  if (!id || !row.reply_to_content) return null
  const visible = await visibleMessageRows(owner, [{ chat_id: chatId, id: messageId }, { chat_id: chatId, id }])
  signal.throwIfAborted()
  if (visible.length !== 2) return null
  return { id, content: row.reply_to_content, sender: row.reply_to_sender_user_id }
}

const sentReply = replica({
  name: 'sentReplyQuote',
  scope: 'account',
  keep: 0,
  networkRead: ({ signal }, owner: string, sent: Sent) => readSentReply(owner, sent, signal),
})

export function SentReplyQuote({ chatId, messageId, label }: Sent & { label: string }) {
  const { t } = useTranslation('messaging')
  // Either end can be withdrawn. The sent row's sequence is different from the original's.
  const read = useAccountRead(sentReply, { chatId, messageId }, sent => sent.chatId)
  const quote = read instanceof Error ? null : read
  const sender = useChatStoreSelect(store => quote?.sender ? store.identitiesById[quote.sender]?.display_name : null)
  const text = read instanceof Error ? messageForUser(read) : read === undefined ? t('message.reference.loading')
    : read ? quoteLineText(t, read).text : t('quoteLine.gone')
  return <OneLineQuote variant="inline" mine={false} sender={sender ?? null} text={text} label={label}
    onOpen={quote ? () => followLink({ kind: 'chat', chatId, messageId: quote.id }) : undefined} />
}
