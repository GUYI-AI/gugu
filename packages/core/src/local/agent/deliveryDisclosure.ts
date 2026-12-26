import { type AgentFailureReason } from '../../shared/agentQuotaReason'
import { turnFailureError } from '../../shared/replyFailure'
import { turnFailureMarker } from '../../shared/ui/systemNotice'

// The failure notice a chat shows for a turn that failed (desktop, Android and iOS hosts alike). No Node API: the iOS
// phone runtime (JavaScriptCore) builds the same row; each host derives the row id from its dedupe key itself.

export type DisclosureRow = {
  agentUserId: string; chatId: string; key: string; reason: AgentFailureReason
  /** The raw error the failure came with, when there is one: said as is for an unclassified reason, read for a quota's reset time. */
  error?: string
  /** The people who asked the agent in this batch (`addressedSenders`): the row answers each of them once. */
  addressed?: readonly AddressedSender[]
}

/** A person who addressed the agent, and the messages of theirs it could not answer. */
export type AddressedSender = { userId: string; messageIds: readonly string[] }

/**
 * The failure row's content: the error as the failing side wrote it (owner 12-17: the error is what it is), through the one
 * error gate. Gugu's own words only where Gugu is the one saying it: a batch it holds or could not hand over, or a failure
 * that came with no text at all. Retained admission gaps use a Chinese pending notice rather than a terminal failure.
 */
const GUGU_CONTENT: Partial<Record<AgentFailureReason, string>> = {
  notAdmitted: '消息已保留，助理就绪后回复。',
  deliveryRejected: 'This message did not reach the assistant and will not be resent automatically.',
  outcomeUnknown: 'Failed to send this message.',
  undelivered: 'Not delivered yet: no running Gugu instance on this device holds this agent. The message stays unread until that instance is open.',
  appUnavailable: 'Not delivered: this came from an App that cannot run where this agent lives.',
}
const NO_TEXT = 'This reply could not be completed. Please try again later.'

function disclosureText(reason: AgentFailureReason, error: string | undefined): string {
  return turnFailureError(error) ?? GUGU_CONTENT[reason] ?? NO_TEXT
}

/**
 * The failure notice's row, the one shape a failure takes in a chat (desktop and phone alike): a system row with a stable
 * id, text and marker, on the source chat's timeline, addressed to the people of this batch who asked (`addressed`).
 * Answering one message, it quotes it; the backend keeps that reference out of Agent routing. Nothing is read back:
 * each failed batch answers its own askers, so a person who asks three times gets three answers.
 * It says the raw error, through the one error gate (`turnFailureError`); the reason in its marker only picks an action.
 */
export function disclosureRow(id: string, input: Omit<DisclosureRow, 'key'>) {
  const answered = input.addressed ?? []
  return {
    id,
    chat_id: input.chatId,
    sender_user_id: input.agentUserId,
    content: disclosureText(input.reason, input.error),
    content_type: 'system' as const,
    client_message_id: turnFailureMarker(id, input.reason),
    ...(answered.length ? { to_user_ids: answered.map(sender => sender.userId) } : {}),
    ...(answered.length === 1 && answered[0]!.messageIds.length === 1 ? { reply_to_message_id: answered[0]!.messageIds[0] } : {}),
  }
}
