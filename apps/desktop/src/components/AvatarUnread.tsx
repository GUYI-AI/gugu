import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatCallPreview } from '@gugu/core/shared/types/chat'
import { CallBadge } from './chat/CallBadge'
import { Chip } from './ui/Chip'

/**
 * A conversation row's unread mark, always on its avatar's top-right corner (owner 11-24): a red count of what calls you
 * (chatLineCalls — a direct message, a mention, a reply to you), otherwise a grey dot when there is other news. The
 * bottom-right corner is the agent's status mark (Avatar). Every row that shows unread draws it through here.
 */
export function AvatarUnread({ calls, news, marked, latest, children }: { calls: number; news: boolean; marked?: boolean; latest?: ChatCallPreview | null; children: ReactNode }) {
  const { t } = useTranslation('messaging')
  const label = t(marked ? 'chatList.markedUnread' : 'chatList.newsNotCallingYou')
  return (
    <span className="gg-avatar-unread">
      {children}
      {calls > 0 ? (
        <CallBadge count={calls} latest={latest} className="gg-avatar-unread-mark" />
      ) : news ? (
        <Chip shape="dot" tone={marked ? 'danger' : 'default'} role="img" aria-label={label} title={label} className="gg-avatar-unread-mark" />
      ) : null}
    </span>
  )
}
