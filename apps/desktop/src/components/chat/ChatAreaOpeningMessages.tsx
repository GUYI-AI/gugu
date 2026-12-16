import type { Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { PhoneGroupEmpty } from '../../mobile/chat/PhoneGroupEmpty'
import { PhoneMessagesEmpty } from '../../mobile/chat/PhoneMessagesEmpty'
import { topicOriginText } from './topicOriginText'
import type { useTopicOrigin } from './useTopicOrigin'

export function PhoneTopicOrigin({ origin }: { origin: NonNullable<ReturnType<typeof useTopicOrigin>> }) {
  const { t } = useTranslation('messaging')
  return <article data-testid="phone-topic-origin" aria-label={t('topic.origin')}
    className="mx-4 mt-2 max-h-[35%] shrink-0 overflow-auto rounded-xl bg-[var(--muted)] px-3 py-2">
    <p className="text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--muted-fg)]">
      {origin.author ? t('topic.originBy', { name: origin.author }) : t('topic.origin')}
    </p>
    <div className="whitespace-pre-wrap break-words text-[length:var(--font-prose-phone)] leading-[var(--lh-prose-phone)]">
      {topicOriginText(origin.message, t('message.attachment'), t('message.widget'))}
    </div>
  </article>
}

export function ChatAreaEmptyMessages({ viewportRef, mobile, groupChatId, hasOrigin }: {
  viewportRef: Ref<HTMLDivElement>
  mobile: boolean
  groupChatId: string | null
  hasOrigin: boolean
}) {
  const { t } = useTranslation('messaging')
  return <div ref={viewportRef} style={mobile
    ? { flex: 1, display: 'grid', placeItems: 'center', padding: 16 }
    : { flex: 1, textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--font-body)', padding: '40px 0' }}>
    {!hasOrigin && (mobile ? groupChatId !== null ? <PhoneGroupEmpty chatId={groupChatId} /> : <PhoneMessagesEmpty /> : t('chatArea.noMessages'))}
  </div>
}
