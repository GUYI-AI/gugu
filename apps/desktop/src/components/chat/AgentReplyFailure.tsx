import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { replyFailureReason, replyFailureCopy, replyFailureResetAt } from '@gugu/core/shared/replyFailure'
import { formatDate } from '../../i18n/format'
import { useAuth } from '../../store/auth'
import { useContactsStore } from '../../store/contactsContext'
import { followLink } from '../../lib/guguLinks'
import type { TurnFailureGroup } from '../../lib/projectTurnFailureMessages'
import { useAgentSessionEntry } from '../session-watch/useAgentSessionRow'
import { InlineAction } from '../settings/addServer/InlineAction'
import { Button } from '../ui/Button'
import { agentReplyFailureParts } from '../../lib/agentTurnFailure'
import { isOwnedAgent } from '@/lib/agents/ownedAgentConversation'

/** Body only: the ordinary MessageBubble supplies avatar, name, quote and time. */
export function AgentReplyFailureBody({ message }: { message: MessageItem & { turnFailure?: TurnFailureGroup } }) {
  const { t } = useTranslation('messaging')
  const { user } = useAuth()
  const { contacts } = useContactsStore()
  const reason = replyFailureReason(message)!
  const { cause, session: needsSession } = replyFailureCopy(reason)
  const reset = cause === 'quota' ? replyFailureResetAt(message.content) : undefined
  const mine = contacts.some(agent => agent.id === message.sender_user_id && isOwnedAgent(agent, user?.id))
  const session = useAgentSessionEntry(mine && needsSession ? message.sender_user_id : null)
  const plural = (message.turnFailure?.count ?? 1) > 1 || !message.reply_to_message_id
  const text = agentReplyFailureParts(reason, { owner: mine, plural })
  return <span data-agent-reply-failure="" className="gg-md-tail-room-inline text-[var(--fg)]">
    {text.lead}<span className="text-[var(--warn-fg)]">{text.cause}</span>{text.tail}
    {reset !== undefined ? <> {t('agent.turnFailure.reply.quotaReset', { time: formatDate(reset, { dateStyle: 'short', timeStyle: 'short' }) })}</> : null}
    {mine && needsSession && session ? <> <InlineAction testId="turn-failure-open-session" onClick={() => followLink({ kind: 'session', sessionId: session.sessionId })}>{t('agent.turnFailure.reply.openSession')}</InlineAction></> : null}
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
