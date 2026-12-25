import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { agentFailureNeedsSession } from '@gugu/core/shared/replyFailure'
import { turnFailureReason } from '@gugu/core/shared/ui/systemNotice'
import { useAuth } from '../../store/auth'
import { useChatStoreSelect } from '../../store/chatContext'
import { isMyAgentInUse } from '../../hooks/useContact'
import { followLink } from '../../lib/guguLinks'
import { useAgentSessionEntry } from '../session-watch/useAgentSessionRow'
import { FailureLine } from '../failure/FailureLine'

/**
 * Body only: the ordinary MessageBubble supplies avatar, name, quote and time. The row's content is the error as the agent's
 * side wrote it (the host's error gate); its reason only says whether opening my agent's session is the way on.
 */
export function AgentReplyFailureBody({ message }: { message: MessageItem }) {
  const { t } = useTranslation('messaging')
  const { user } = useAuth()
  const sender = message.sender_user_id ?? ''
  const mine = useChatStoreSelect(store => isMyAgentInUse(store.identitiesById[sender], store.profilesById[sender], user?.id))
  const session = useAgentSessionEntry(mine && agentFailureNeedsSession(turnFailureReason(message)) ? message.sender_user_id : null)
  return <div data-agent-reply-failure="" className="gg-md-tail-room-inline">
    <FailureLine word={t('agent.turnFailure.reply.failed')} raw={message.content ?? ''}
      action={session ? { label: t('agent.turnFailure.reply.openSession'), testId: 'turn-failure-open-session', run: () => followLink({ kind: 'session', sessionId: session.sessionId }) } : null} />
  </div>
}
