import type { CSSProperties, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useMobileShell } from '@/hooks/useMobileShell'
import type { ChatCallPreview } from '@gugu/core/shared/types/chat'
import { CallBadge } from './chat/CallBadge'
import { Chip } from './ui/Chip'

type UnreadProps = { calls: number; news: boolean; marked?: boolean; latest?: ChatCallPreview | null }

/** Only a real count can point to a message. A manual reminder shows one until a real count replaces it. */
export function UnreadMark({ calls, news, marked, latest, at, className }: UnreadProps & { at?: boolean; className?: string }) {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  if (calls > 0) return <CallBadge mobile={mobile} count={calls} latest={latest} at={at} className={className} />
  if (!marked && !news) return null
  const label = t(marked ? 'chatList.markedUnread' : 'chatList.newsNotCallingYou')
  return <Chip data-chat-count={!mobile && marked ? '' : undefined} shape={marked ? 'count' : 'dot'} tone={marked ? 'danger' : 'default'} role="img" aria-label={label} title={label} className={className}>
    {marked ? '1' : null}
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
