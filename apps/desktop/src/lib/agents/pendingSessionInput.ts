import { inputShown, inputTakenOver, type PendingPrompt } from '@session-chat/state/pending-prompt'
import { type TranscriptTurn } from '@gugu/session-core/acp/client'
import { i18n } from '@/i18n'
import { messageForUser } from '../userFacingError'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import type { HostPendingRow, SessionInput, SessionInputFailure } from '../sessionInput'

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
  return { id: input.id, text: input.text, sentAt: input.createdAt,
    ...(input.annotations?.length ? { annotations: input.annotations } : {}) }
}

/** The sender's own copy, wherever it is drawn: refused by its host, or not answered after its attempts (undelivered:
 * nothing sends it again until its host or the network comes back), it is not sent and offers its resend, the same write
 * again; one whose files are gone offers none (they must be chosen again). Anything else is still being sent, again on
 * its own after a failure, with the reason to read. */
export function senderInputDelivery(input: SessionInput): NonNullable<PendingPrompt['delivery']> {
  if (input.retrying) return { state: 'sending', retrying: true, reason: i18n.t('outbox.retrying', { ns: 'messaging' }) }
  if (input.admission === 'rejected' || input.undelivered) {
    const reason = input.failure ? sessionInputFailureText(input.failure) : undefined
    const needsFile = input.failure?.code === 'send-failed' && input.failure.needsFile === true
    return { state: 'failed', retryable: !needsFile, reason, error: reason }
  }
  return input.failure ? { state: 'waiting', retryable: false, reason: sessionInputWaitingReason(input.failure), error: sessionInputFailureText(input.failure) } : { state: 'sending' }
}

function senderPrompt(input: SessionInput): PendingPrompt {
  return { ...senderFields(input), held: true, delivery: senderInputDelivery(input) }
}

/** The sender's copy of one ordinary input, until its host draws it: its row, or (`emitsInserts`, a host that draws the
 * messages it holds in the timeline) its message there. From then on the host's is its one owner and this copy draws
 * nothing. `atRest`: the host runs and starts nothing for the session (`lifeAtRest`). */
export function projectSessionPendingInput(prior: PendingPrompt | null, sender: readonly SessionInput[],
  host: readonly HostPendingRow[], turns: readonly TranscriptTurn[], emitsInserts: boolean, atRest = false): PendingPrompt | null {
  const hosted = (id: string) => host.some(row => row.messageId === id)
  // A row this page saw its host hold (`hostSequence`) and hold no more, with nothing running to have taken it: it was
  // stopped and deleted while this page did not hear of it. The timeline will not have it.
  const letGo = atRest && prior?.hostSequence !== undefined && !hosted(prior.id)
  const previous = letGo || sender.some(row => row.id === prior?.id && row.admission === 'rejected') ? null : prior
  const ordinary = sender.filter(row => row.admission !== 'rejected' && row.queued === false && !hosted(row.id))
  const terminal = previous?.delivery?.state === 'failed' || previous?.delivery?.state === 'unknown'
  const input = ordinary.find(row => !previous?.delivery || row.id === previous.id)
    ?? (terminal ? ordinary.find(row => row.id !== previous?.id) : undefined)
  // Its sender row ended (the host acknowledged it): on a host that draws it in the timeline the copy holds its place,
  // receiving, until the timeline takes it over (`inputTakenOver`). Its host row says nothing of that: it comes by another channel, before the
  // timeline does, and dropping the copy then leaves its place empty until the timeline arrives. Elsewhere the host's
  // answer was the last word: a message it took at once has no row, and nothing would ever take the copy over.
  const prompt = input ? senderPrompt(input) : emitsInserts && previous?.delivery
    && !(previous.delivery.state === 'failed' && previous.delivery.retryable === true)
    ? { ...previous, held: true, delivery: { state: 'receiving' as const }, ...hostSequenceOf(host, previous.id) } : null
  return prompt && !inputTakenOver(prompt.id, turns) ? prompt : null
}

function hostSequenceOf(host: readonly HostPendingRow[], id: string): Pick<PendingPrompt, 'hostSequence'> {
  const row = host.find(one => one.messageId === id)
  return row ? { hostSequence: row.seq } : {}
}

/** Rejected inputs use ordinary transcript messages, including more than one refusal for a task. */
export function projectRejectedSessionInputs(sender: readonly SessionInput[], turns: readonly TranscriptTurn[]): PendingPrompt[] {
  return senderCopies(sender.filter(input => input.admission === 'rejected'), turns)
}

/**
 * The task page's sender copies beside its one drawn input (`projectSessionPendingInput`, `drawn`): the refused ones, and
 * every other ordinary input its host does not hold yet. One lane sends a session's inputs one at a time, so those wait
 * behind the drawn one (its files still going up) and are drawn after it, each until its host holds it.
 */
export function projectSenderSessionInputs(sender: readonly SessionInput[], host: readonly HostPendingRow[],
  turns: readonly TranscriptTurn[], drawn: string | null): PendingPrompt[] {
  return senderCopies(sender.filter(input => input.admission === 'rejected' || input.queued === false && input.id !== drawn
    && !host.some(row => row.messageId === input.id)), turns)
}

function senderCopies(inputs: readonly SessionInput[], turns: readonly TranscriptTurn[]): PendingPrompt[] {
  return inputs.flatMap(input => {
    const prompt: PendingPrompt = { ...senderFields(input), held: true, fromSender: true, delivery: senderInputDelivery(input) }
    return inputShown(prompt.id, turns) ? [] : [prompt]
  })
}
