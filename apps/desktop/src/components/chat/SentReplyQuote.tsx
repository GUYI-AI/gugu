import { useLayoutEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { followLink } from '@/lib/guguLinks'
import { messageForUser } from '@/lib/userFacingError'
import { useChatStoreSelect } from '@/store/chatContext'
import { OneLineQuote } from './OneLineQuote'
import { quoteLineText } from './quoteLineText'
import { useSentReply, type SentReplyTarget } from './useMessageReference'

export function SentReplyQuote({ chatId, messageId, label, onLine }: SentReplyTarget & {
  label: string
  onLine: (line: { sender: string | null; text: string }) => void
}) {
  const { t } = useTranslation('messaging')
  const read = useSentReply({ chatId, messageId })
  const quote = read instanceof Error ? null : read
  const sender = useChatStoreSelect(store => quote?.sender ? store.identitiesById[quote.sender]?.display_name : null)
  const text = read instanceof Error ? messageForUser(read) : read === undefined ? t('message.reference.loading')
    : read ? quoteLineText(t, read).text : t('quoteLine.gone')
  useLayoutEffect(() => {
    if (read !== undefined) onLine({ sender: sender ?? null, text })
  }, [onLine, read, sender, text])
  return <OneLineQuote variant="inline" mine={false} sender={sender ?? null} text={text} label={label}
    onOpen={quote ? () => followLink({ kind: 'chat', chatId, messageId: quote.id }) : undefined} />
}
