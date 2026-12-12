import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useTranslation } from 'react-i18next'
import { AtSignPlain } from '@/lib/icons'
import { CallBadge } from './CallBadge'
import './conversationUnreadJumps.css'

type Jump = { count: number; onJump: () => void }

export function MentionJump({ count, onJump, mobile = false, busy = false }: Jump & { mobile?: boolean; busy?: boolean }) {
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
