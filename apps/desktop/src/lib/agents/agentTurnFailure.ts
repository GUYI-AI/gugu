// #2115 普通 ACP 回合失败:composer 槽里那一条失败(宿主没在聊天里说的那种),来自失败命令行(storedAgentTurnFailures)。
// 原因是宿主落命令时分好的码(deviceCommands 的 reply_notice + reason);没分类的(generic)带上命令行的原始错误(`error`)。

import { i18n } from '@/i18n'
import { turnFailurePresentation } from '@gugu/core/shared/turnFailurePresentation'
import type { AgentFailureReason } from '@gugu/core/shared/agentQuotaReason'
import { isReplyFailure, replyFailureCopy } from '@gugu/core/shared/replyFailure'

export interface AgentTurnFailure {
  agentUserId: string
  /** 失败的 agent.deliver 命令 id——「重试」按它 CAS error→pending 重排原命令。 */
  commandId: string
  reason: AgentFailureReason
  /** generic 时 agent 自己的原始错误,原样显示。 */
  detail?: string
  /** 失败时刻（墙钟 ms），显示相对时间用。 */
  at: number
}

/** A failure row's line in the viewer's language (the quick chat, the chat-list preview, the notification): a reply failure says its approved sentence; any other says its card title. */
export function agentFailureText(reason: AgentFailureReason): string {
  if (isReplyFailure(reason)) {
    const text = agentReplyFailureParts(reason)
    return text.lead + text.cause + text.tail
  }
  return i18n.t(turnFailurePresentation(reason).titleKey, { ns: 'messaging' })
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
