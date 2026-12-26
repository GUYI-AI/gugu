import { useTranslation } from 'react-i18next'
import type { ChatCallPreview } from '@gugu/core/shared/types/chat'
import { storedMessageLink } from '@gugu/core/shared/ui/guguLink'
import { followLink } from '../../lib/guguLinks'
import { Chip } from '../ui/Chip'
import { unreadLabel } from '@/lib/chatLineUnread'

export function CallBadge({ count, latest, at = false, className, mobile = false }: {
  mobile?: boolean
  count: number
  latest?: ChatCallPreview | null
  at?: boolean
  className?: string
}) {
  const { t } = useTranslation('messaging')
  const badge = <Chip data-chat-count={mobile ? undefined : ''} tone="danger" shape="count" className={latest ? undefined : className}>
    {at ? '@' : ''}{mobile && count > 99 ? '99+' : unreadLabel(count)}
  </Chip>
  if (!latest) return badge
  // A stored message's id is not always a UUID (a friend-accept greeting is `friend-accept:<request>`).
  const href = storedMessageLink(latest.chat_id, latest.message_id)
  return <a href={href} className={className} aria-label={t('chatList.openLatestCall', { count })}
    title={latest.preview} onDoubleClick={event => event.stopPropagation()}
    onClick={event => { event.preventDefault(); event.stopPropagation(); followLink(href) }}>{badge}</a>
}
