import { useRef, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useReplica } from '@/lib/replica'
import { countSends, ordinaryUnread } from '@/lib/messages/ordinaryUnread'
import type { ChatCallPreview, UnreadSpan } from '@gugu/core/shared/types/chat'
import { unreadLabel } from '@/lib/chatLineUnread'
import { useNearViewport } from './chat/useNearViewport'
import { CallBadge } from './chat/CallBadge'
import { Chip } from './ui/Chip'

type UnreadProps = { calls: number; news: boolean; span?: UnreadSpan; marked?: boolean; latest?: ChatCallPreview | null }

/** Only a real count can point to a message. A manual reminder shows one until a real count replaces it. */
export function UnreadMark({ calls, news, span, marked, latest, at, className }: UnreadProps & { at?: boolean; className?: string }) {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  if (calls > 0) return <CallBadge mobile={mobile} count={calls} latest={latest} at={at} className={className} />
  if (!marked && !news) return null
  if (!mobile && !marked && span) return <OrdinaryCount span={span} className={className} />
  const label = t(marked ? 'chatList.markedUnread' : 'chatList.newsNotCallingYou')
  return <Chip data-chat-count={!mobile && marked ? '' : undefined} shape={marked ? 'count' : 'dot'} tone={marked ? 'danger' : 'default'} role="img" aria-label={label} title={label} className={className}>
    {marked ? '1' : null}
  </Chip>
}

function OrdinaryCount({ span, className }: { span: UnreadSpan; className?: string }) {
  const { t } = useTranslation('messaging')
  const { chatId, first, through, live } = span
  const ref = useRef<HTMLSpanElement>(null)
  const near = useNearViewport(ref, first <= through, '80px 0px')
  const snapshot = useReplica(ordinaryUnread, first <= through ? [chatId, first, through] : null, { read: near })
  const count = first > through ? countSends(live) : snapshot.state === 'value' ? countSends(live, snapshot.value) : null
  const label = snapshot.state === 'error' || (snapshot.state === 'value' && snapshot.error)
    ? t('chatList.newsCountFailed') : t('chatList.newsNotCallingYou')
  if (count === 0) return null
  return <Chip ref={ref} data-chat-count={count ? '' : undefined} shape={count ? 'count' : 'dot'} role="img"
    aria-label={count ? `${count} · ${label}` : label} title={label} className={className}>
    {count ? unreadLabel(count) : null}
  </Chip>
}

/** The top-right corner holds the conversation mark. The bottom-right corner belongs to the agent's status. */
export function AvatarUnread({ children, size = 40, ...mark }: UnreadProps & { children: ReactNode; size?: number }) {
  return (
    <span className="gg-avatar-unread" style={{ '--chat-count-height': `${Math.round(size * 0.43)}px` } as CSSProperties}>
      {children}
      <UnreadMark {...mark} className="gg-avatar-unread-mark" />
    </span>
  )
}
