import { useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useMobileShell } from '@/hooks/useMobileShell'
import { unreadLabel } from '@/lib/chatLineUnread'
import { unreadCount } from '@/lib/messages/unreadCounts'
import { useReplica, valueOf } from '@/lib/replica'
import type { ChatCallPreview, ChatItem } from '@gugu/core/shared/types/chat'
import { CallBadge } from './chat/CallBadge'
import { useNearViewport } from './chat/useNearViewport'
import { Chip } from './ui/Chip'

/** The conversation whose unread messages a mark stands for, as far as it is read. */
export type Unread = Pick<ChatItem, 'id' | 'last_read_seq' | 'next_message_seq'>
type UnreadProps = { calls: number; news: boolean; unreadOf?: Unread; marked?: boolean; latest?: ChatCallPreview | null }

/** Only a real count can point to a message. A manual reminder shows one until a real count replaces it. */
export function UnreadMark({ calls, news, unreadOf, marked, latest, at, className }: UnreadProps & { at?: boolean; className?: string }) {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  if (calls > 0) return <CallBadge mobile={mobile} count={calls} latest={latest} at={at} className={className} />
  if (!marked && !news) return null
  if (!mobile && !marked && unreadOf) return <NewsCount key={unreadOf.id} of={unreadOf} className={className} />
  const label = t(marked ? 'chatList.markedUnread' : 'chatList.newsNotCallingYou')
  return <Chip data-chat-count={!mobile && marked ? '' : undefined} shape={marked ? 'count' : 'dot'} tone={marked ? 'danger' : 'default'} role="img" aria-label={label} title={label} className={className}>
    {marked ? '1' : null}
  </Chip>
}

/** The grey number of news that does not call me; a dot until the server says how many, or where it cannot. */
function NewsCount({ of, className }: { of: Unread; className?: string }) {
  const { t } = useTranslation('messaging')
  const ref = useRef<HTMLSpanElement>(null)
  const near = useNearViewport(ref, true, '80px 0px')
  const count = valueOf(useReplica(unreadCount, [of.id, of.last_read_seq, of.next_message_seq], { read: near, keepPrevious: true }))
  const label = t('chatList.newsNotCallingYou')
  return <Chip ref={ref} data-chat-count={count ? '' : undefined} shape={count ? 'count' : 'dot'} role="img"
    aria-label={count ? `${count} · ${label}` : label} title={label} className={className}>
    {count ? unreadLabel(count) : null}
  </Chip>
}

/** The top-right corner holds the conversation mark. The bottom-right corner belongs to the agent's status. */
export function AvatarUnread({ children, ...mark }: UnreadProps & { children: ReactNode }) {
  return (
    <span className="gg-avatar-unread">
      {children}
      <UnreadMark {...mark} className="gg-avatar-unread-mark" />
    </span>
  )
}
