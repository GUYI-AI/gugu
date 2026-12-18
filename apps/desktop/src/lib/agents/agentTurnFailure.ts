import { i18n } from '@/i18n'
import type { AgentFailureReason } from '@gugu/core/shared/agentQuotaReason'
import { isReplyFailure, replyFailureCopy } from '@gugu/core/shared/replyFailure'

/** A failure row's line in the viewer's language (the chat-list preview, the notification): the bubble's own words. */
export function agentFailureText(reason: AgentFailureReason, content: string): string {
  if (!isReplyFailure(reason)) return content
  const text = agentReplyFailureParts(reason)
  return text.lead + text.cause + text.tail
}

/** The bubble and list preview use the same approved sentence and locale keys. */
export function agentReplyFailureParts(reason: AgentFailureReason, { owner = false, plural = false } = {}) {
  const { cause, session } = replyFailureCopy(reason)
  const say = (key: string) => i18n.t(`agent.turnFailure.reply.${key}`, { ns: 'messaging' })
  return {
    lead: say(`${cause}.lead`),
    cause: say(`${cause}.cause`),
    tail: say(`${cause}.tail`) + say(plural ? 'many' : 'one')
      + say(session ? (owner ? 'changeModel' : 'afterRecovery') : cause === 'rateLimited' ? 'afterRecovery' : 'tryAgain'),
  }
}
