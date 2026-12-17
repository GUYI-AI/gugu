import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { isReplyFailure, replyFailureReason, replyFailureCopy, replyFailureResetAt } from '@gugu/core/shared/replyFailure'
import { formatDate } from '../../i18n/format'
import { useAuth } from '../../store/auth'
import { useChatStoreSelect } from '../../store/chatContext'
import { isMyAgentInUse } from '../../hooks/useContact'
import { followLink } from '../../lib/guguLinks'
import { useAgentSessionEntry } from '../session-watch/useAgentSessionRow'
import { InlineAction } from '../settings/addServer/InlineAction'
import { agentReplyFailureParts } from '../../lib/agentTurnFailure'

/**
 * Body only: the ordinary MessageBubble supplies avatar, name, quote and time. A failure is the Agent's own message: an
 * approved reason in its approved words, any other as the row says it (the agent's error, through the host's error gate).
 */
export function AgentReplyFailureBody({ message }: { message: MessageItem }) {
  const reason = replyFailureReason(message)!
  if (!isReplyFailure(reason)) return <span data-agent-reply-failure="" className="gg-md-tail-room-inline whitespace-pre-wrap break-words text-[var(--fg)]">{message.content}</span>
  return <ApprovedReplyFailure message={message} reason={reason} />
}

function ApprovedReplyFailure({ message, reason }: { message: MessageItem; reason: NonNullable<ReturnType<typeof replyFailureReason>> }) {
  const { t } = useTranslation('messaging')
  const { user } = useAuth()
  const { quota, session: needsSession } = replyFailureCopy(reason)
  const reset = quota ? replyFailureResetAt(message.content) : undefined
  const sender = message.sender_user_id ?? ''
  const mine = useChatStoreSelect(store => isMyAgentInUse(store.identitiesById[sender], store.profilesById[sender], user?.id))
  const session = useAgentSessionEntry(mine && needsSession ? message.sender_user_id : null)
  const plural = !message.reply_to_message_id
  const text = agentReplyFailureParts(reason, { owner: mine, plural })
  return <span data-agent-reply-failure="" className="gg-md-tail-room-inline text-[var(--fg)]">
    {text.lead}<span className="text-[var(--warn-fg)]">{text.cause}</span>{text.tail}
    {reset !== undefined ? <> {t('agent.turnFailure.reply.quotaReset', { time: formatDate(reset, { dateStyle: 'short', timeStyle: 'short' }) })}</> : null}
    {mine && needsSession && session ? <> <InlineAction testId="turn-failure-open-session" onClick={() => followLink({ kind: 'session', sessionId: session.sessionId })}>{t('agent.turnFailure.reply.openSession')}</InlineAction></> : null}
  </span>
}
