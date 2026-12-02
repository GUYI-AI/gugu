import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { replyFailureReason, replyFailureCopy } from '@gugu/core/shared/replyFailure'
import { useAuth } from '../../store/auth'
import { useContactsStore } from '../../store/contactsContext'
import { followLink } from '../../lib/guguLinks'
import type { TurnFailureGroup } from '../../lib/projectTurnFailureMessages'
import { useAgentSessionEntry } from '../session-watch/useAgentSessionRow'
import { InlineAction } from '../settings/addServer/InlineAction'
import { Button } from '../ui/Button'

/** Body only: the ordinary MessageBubble supplies avatar, name, quote and time. */
export function AgentReplyFailureBody({ message }: { message: MessageItem & { turnFailure?: TurnFailureGroup } }) {
  const { t } = useTranslation('messaging')
  const { user } = useAuth()
  const { contacts } = useContactsStore()
  const reason = replyFailureReason(message)!
  const { cause, session: needsSession } = replyFailureCopy(reason)
  const mine = !!user && contacts.some(agent => agent.id === message.sender_user_id && agent.owner_user_id === user.id)
  const session = useAgentSessionEntry(mine && needsSession ? message.sender_user_id : null)
  const plural = (message.turnFailure?.count ?? 1) > 1 || !message.reply_to_message_id
  return <span data-agent-reply-failure="" className="gg-md-tail-room-inline" style={{ color: 'var(--fg)' }}>
    {t(`agent.turnFailure.reply.${cause}.lead`)}<span style={{ color: 'var(--warn-fg)' }}>{t(`agent.turnFailure.reply.${cause}.cause`)}</span>
    {t(`agent.turnFailure.reply.${cause}.tail`)}{t(`agent.turnFailure.reply.${plural ? 'many' : 'one'}`)}
    {t(`agent.turnFailure.reply.${needsSession ? (mine ? 'changeModel' : 'afterRecovery') : cause === 'rateLimited' ? 'afterRecovery' : 'tryAgain'}`)}
    {mine && needsSession && session ? <> <InlineAction testId="turn-failure-open-session" onClick={() => followLink({ kind: 'session', agentId: message.sender_user_id! })}>{t('agent.turnFailure.reply.openSession')}</InlineAction></> : null}
  </span>
}

/** The persisted successful reply, rather than a timer, collapses the incident. */
export function ReplyFailureRecovery({ message, name, children }: { message: MessageItem & { turnFailure?: TurnFailureGroup }; name: string; children: ReactNode }) {
  const { t } = useTranslation('messaging')
  const [expanded, setExpanded] = useState(false)
  if (!replyFailureReason(message) || !message.turnFailure?.recovered) return children
  return <div data-agent-failure-recovered="">
    <div className="system-message-notice"><Button variant="ghost" size="sm" className="h-auto min-h-0 max-[719px]:min-h-0 p-0 text-[var(--faint-fg)] font-[inherit]" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {t('agent.turnFailure.card.recovered', { name, count: message.turnFailure.count })}
    </Button></div>
    {expanded ? children : null}
  </div>
}
