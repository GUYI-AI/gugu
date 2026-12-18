import type { Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { PhoneGroupEmpty } from '../../mobile/chat/PhoneGroupEmpty'
import { PhoneMessagesEmpty } from '../../mobile/chat/PhoneMessagesEmpty'
import { topicOriginText } from './topicOriginText'
import type { useTopicOrigin } from './useTopicOrigin'

/** A topic's original message: the first item of the topic's history, scrolling away with the messages under it. */
export function PhoneTopicOrigin({ origin }: { origin: NonNullable<ReturnType<typeof useTopicOrigin>> }) {
  const { t } = useTranslation('messaging')
  return <article data-testid="phone-topic-origin" aria-label={t('topic.origin')}
    className="mx-4 my-2 rounded-xl bg-[var(--muted)] px-3 py-2">
    <p className="text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--muted-fg)]">
      {origin.author ? t('topic.originBy', { name: origin.author }) : t('topic.origin')}
    </p>
    <div className="whitespace-pre-wrap break-words text-[length:var(--font-prose-phone)] leading-[var(--lh-prose-phone)]">
      {topicOriginText(origin.message, t('message.attachment'), t('message.widget'))}
    </div>
  </article>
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
    ? { flex: 1, display: 'grid', placeItems: 'center', padding: 16 }
    : { flex: 1, textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--font-body)', padding: '40px 0' }}>
    {mobile ? groupChatId !== null ? <PhoneGroupEmpty chatId={groupChatId} /> : <PhoneMessagesEmpty /> : t('chatArea.noMessages')}
  </div>
}
