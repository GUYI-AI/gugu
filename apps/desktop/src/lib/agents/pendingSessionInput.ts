import { pendingPromptLanded, type PendingPrompt } from '@session-chat/state/pending-prompt'
import { type TranscriptTurn } from '@gugu/session-core/acp/client'
import { i18n } from '@/i18n'
import { messageForUser } from '../userFacingError'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import type { HostPendingRow, SessionInput, SessionInputFailure } from '../sessionInput'

export function sessionInputBaseline(turns: readonly TranscriptTurn[]): Pick<SessionInput, 'baseline' | 'afterTurnId'> {
  return { baseline: turns.flatMap(turn => turn.items.flatMap(item => item.kind === 'message' && item.role === 'user' ? [item.id] : [])),
    afterTurnId: turns.at(-1)?.id }
}

export function sessionInputFailureText(failure: SessionInputFailure): string {
  if (failure.code === 'send-failed') return messageForUser(failure.message)
  const key = { 'host-offline': 'hostOffline', 'host-not-ready': 'hostNotReady',
    'phone-unconfirmed': 'phoneUnconfirmed', 'no-acknowledgement': 'noAcknowledgement' }[failure.code]
  return i18n.t(`message.sendStatus.failure.${key}`, { ns: 'messaging' })
}

/** A short attempt status; custody is determined by the retained sender row, never this label. */
function sessionInputWaitingReason(failure: SessionInputFailure): string {
  const key = failure.code === 'host-offline' ? 'transcript.waitingHostOffline'
    : failure.code === 'host-not-ready' ? 'transcript.waitingHostNotReady'
    : failure.code === 'send-failed' ? 'transcript.waitingSendInterrupted' : 'transcript.waitingAcknowledgement'
  return translateSessionMessage(key)
}

function senderFields(input: SessionInput) {
  return { id: input.id, text: input.text, sentAt: input.createdAt, baselineMessageIds: input.baseline, afterTurnId: input.afterTurnId,
    ...(input.annotations?.length ? { annotations: input.annotations } : {}) }
}

/** The sender's own copy, wherever it is drawn: refused by its host it needs the person; anything else is still being
 * sent, again on its own after a failure or once its host is back. An exhausted upload can show failed without
 * guessing what the host took: it never reached the host, and still retries on recovery with the same id. */
export function senderInputDelivery(input: SessionInput): NonNullable<PendingPrompt['delivery']> {
  if (input.admission === 'rejected' || input.undelivered && input.failure?.code === 'send-failed' && input.failure.beforeHost) {
    const reason = input.failure ? sessionInputFailureText(input.failure) : undefined
    return { state: 'failed', retryable: true, reason, error: reason }
  }
  return input.failure ? { state: 'waiting', retryable: false, reason: sessionInputWaitingReason(input.failure), error: sessionInputFailureText(input.failure) } : { state: 'sending' }
}

function senderPrompt(input: SessionInput): PendingPrompt {
  return { ...senderFields(input), held: true, delivery: senderInputDelivery(input) }
}

/** The sender's copy of one ordinary input, until the host holds it: from then on its host row is its one owner
 * (`projectSessionPendingDeliveries`), and this copy draws nothing. */
export function projectSessionPendingInput(prior: PendingPrompt | null, sender: readonly SessionInput[],
  host: readonly HostPendingRow[], turns: readonly TranscriptTurn[]): PendingPrompt | null {
  const hosted = (id: string) => host.some(row => row.messageId === id)
  const previous = sender.some(row => row.id === prior?.id && row.admission === 'rejected') ? null : prior
  const ordinary = sender.filter(row => row.admission !== 'rejected' && row.queued === false && !hosted(row.id))
  const terminal = previous?.delivery?.state === 'failed' || previous?.delivery?.state === 'unknown'
  const input = ordinary.find(row => !previous?.delivery || row.id === previous.id)
    ?? (terminal ? ordinary.find(row => row.id !== previous?.id) : undefined)
  // Its sender row ended (the host acknowledged it), its host row not seen yet: the copy holds its place, receiving,
  // until the host row takes it.
  const prompt = input ? senderPrompt(input) : previous?.delivery && !hosted(previous.id)
    && !(previous.delivery.state === 'failed' && previous.delivery.retryable === true)
    ? { ...previous, held: true, delivery: { state: 'receiving' as const } } : null
  return prompt && !pendingPromptLanded(prompt, turns) ? prompt : null
}

/** Rejected inputs use ordinary transcript messages, including more than one refusal for a task. */
export function projectRejectedSessionInputs(sender: readonly SessionInput[], turns: readonly TranscriptTurn[]): PendingPrompt[] {
  return sender.filter(input => input.admission === 'rejected').flatMap(input => {
    const prompt: PendingPrompt = { ...senderFields(input), held: true, senderRejected: true, delivery: senderInputDelivery(input) }
    return pendingPromptLanded(prompt, turns) ? [] : [prompt]
  })
}
