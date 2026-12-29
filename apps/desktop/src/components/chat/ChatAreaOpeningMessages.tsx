import type { Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { PhoneGroupEmpty } from '../../mobile/chat/PhoneGroupEmpty'
import { PhoneMessagesEmpty } from '../../mobile/chat/PhoneMessagesEmpty'
import { rendererLogger } from '@/lib/log'
import { notify } from '@/lib/notices'
import { openLinkTarget } from '@/lib/session/guguLinks'
import { EmptyChatWords } from './HumanDmFriendshipNotice'
import { OneLineQuote } from './OneLineQuote'
import { quoteLineText } from './quoteLineText'
import { ComposerCardMark } from './ComposerCardView'
import { composerCardCopy } from '../../lib/composerCardCopy'
import type { useTopicOrigin } from './useTopicOrigin'

const topicOriginLog = rendererLogger('chat/topic-origin')

/** A topic's original message: the first item of the topic's history, one line that goes back to that message in its chat. */
export function PhoneTopicOrigin({ origin }: { origin: NonNullable<ReturnType<typeof useTopicOrigin>> }) {
  const { t } = useTranslation('messaging')
  const { message } = origin
  // The same line a reply's quote of this message shows (@@@quote-line-text).
  const line = quoteLineText(t, { id: message.id, content: message.content, gone: !!message.retracted_at })
  return <OneLineQuote testId="phone-topic-origin" className="mx-3 my-1"
    lead={line.card && <ComposerCardMark type={line.card} agentUserId={null} size={12} />}
    sender={line.card ? t(composerCardCopy[line.card].head) : origin.author} text={line.text} label={t('topic.origin')}
    onOpen={() => {
      openLinkTarget({ kind: 'chat', chatId: message.chat_id, messageId: message.id }).catch((error: unknown) => {
        topicOriginLog.error({ error, chatId: message.chat_id }, 'open the topic\'s original message failed')
        if (error instanceof Error) notify({ tier: 'error', title: error.message })
      })
    }} />
}

export function ChatAreaEmptyMessages({ viewportRef, mobile, groupChatId, origin }: {
  viewportRef: Ref<HTMLDivElement>
  mobile: boolean
  groupChatId: string | null
  /** A topic with no replies yet: its original message is the whole history, at the top, as in a list. */
  origin: ReturnType<typeof useTopicOrigin>
}) {
  const { t } = useTranslation('messaging')
  if (origin) return <div ref={viewportRef} className="min-h-0 flex-1 overflow-y-auto"><PhoneTopicOrigin origin={origin} /></div>
  return <div ref={viewportRef} style={mobile
    ? { flex: 1, minHeight: 0, display: 'grid', gridTemplateRows: 'minmax(0, 1fr)', placeItems: 'center', padding: 16 }
    : { flex: 1, textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--font-body)', padding: '40px 0' }}>
    <EmptyChatWords>{mobile ? groupChatId !== null ? <PhoneGroupEmpty chatId={groupChatId} /> : <PhoneMessagesEmpty /> : t('chatArea.noMessages')}</EmptyChatWords>
  </div>
}
