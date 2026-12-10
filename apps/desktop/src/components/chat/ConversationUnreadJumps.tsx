import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { composerSlotClass, composerSlotInnerClass } from '@gugu/session-chat-ui/composer-layout'
import { useTranslation } from 'react-i18next'
import { ArrowUp, AtSignPlain } from '@/lib/icons'
import { CallBadge } from './CallBadge'
import './conversationUnreadJumps.css'

type Jump = { count: number; onJump: () => void; mobile?: boolean }

export function NewMessagesJump({ count, onJump, mobile = false }: Jump) {
  const { t } = useTranslation('messaging')
  if (count <= 0) return null
  return (
    <div className={`${composerSlotClass} gg-chat-news-jump-slot`}>
      <div className={`${composerSlotInnerClass} gg-chat-news-jump-column`}>
        <ButtonPrimitive type="button" className="gg-chat-unread-jump gg-chat-news-jump"
          data-unread-above="" data-mobile={mobile || undefined} onClick={onJump}>
          {/* Solar's built-in 1.5px at viewBox 24 renders as .875px at 14. */}
          <ArrowUp size={14} />
          {t('chatArea.unreadAbove', { count, shown: count > 99 ? '99+' : count })}
        </ButtonPrimitive>
      </div>
    </div>
  )
}

export function MentionJump({ count, onJump, mobile = false, busy = false }: Jump & { busy?: boolean }) {
  const { t } = useTranslation('messaging')
  if (count <= 0) return null
  return (
    <ButtonPrimitive type="button" className="gg-chat-unread-jump gg-chat-mention-jump"
      data-unread-mention="" data-mobile={mobile || undefined}
      aria-label={t('chatArea.jumpOldestMention', { count })} aria-busy={busy || undefined}
      aria-disabled={busy || undefined} onClick={() => { if (!busy) onJump() }}>
      <AtSignPlain size={16} strokeWidth={0.875} absoluteStrokeWidth />
      <CallBadge count={count} className="gg-chat-mention-jump-count" />
    </ButtonPrimitive>
  )
}
