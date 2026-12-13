import { coreLogger } from '../../log'

const log = coreLogger('agent-inbox-reader')
type Retry = { attempts: number; timer?: ReturnType<typeof setTimeout> }
const retries = new Map<string, Retry>()

/** A new real trigger supersedes the timer, but consecutive failures retain their backoff. */
export function beginInboxAttempt(agentUserId: string): void {
  const retry = retries.get(agentUserId)
  if (retry?.timer) clearTimeout(retry.timer)
}

export function clearInboxRetry(agentUserId: string): void {
  beginInboxAttempt(agentUserId)
  retries.delete(agentUserId)
}

/** Only rejected pulls enter here. Normal admission deferrals and settled turns never poll. */
export function retryInboxFailure(agentUserId: string, error: unknown, pull: () => void): void {
  const retry = retries.get(agentUserId) ?? { attempts: 0 }
  if (retry.timer) clearTimeout(retry.timer)
  retry.attempts += 1
  const delayMs = Math.min(60_000, 1000 * 2 ** Math.min(retry.attempts - 1, 6))
  retry.timer = setTimeout(() => {
    if (retries.get(agentUserId) !== retry) return
    retry.timer = undefined
    pull()
  }, delayMs)
  retry.timer.unref()
  retries.set(agentUserId, retry)
  log.warn({ agentUserId, attempt: retry.attempts, delayMs, err: error instanceof Error ? error.message : String(error) },
    'agent inbox pull retry scheduled; unread rows will be pulled without another message')
}

/**
 * Something the host owes the cloud about rows it holds failed (a network error or a 5xx): the read receipt of rows
 * its agent accepted, or the close of rows that will never arrive. It is said again with backoff, by the rows' owner
 * (`again`), NOT BY PULLING: a closed row is never pulled again, so a retry that waited for a pull would wait forever.
 * EACH DEBT KEEPS ITS OWN COUNT AND ITS OWN TIMER (`key` names the rows). ONE DEBT LANDING, FAILING OR RUNNING OUT SAYS
 * NOTHING ABOUT ANOTHER. Bounded; a debt that ran out STAYS RUN OUT for a while (`SPENT_DEBT_KEPT_MS`) or until it
 * lands: a late answer to a request still in flight, or the same debt reported once more, must not buy it a second
 * budget. All of it belongs to one sign-in and is forgotten at sign-out (`forgetInboxReceiptDebts`).
 */
const RECEIPT_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 16_000]
/** A spent debt is remembered this long: far longer than any request stays in flight, far shorter than for good. */
const SPENT_DEBT_KEPT_MS = 10 * 60_000
const receiptRetries = new Map<string, Retry & { spentAt?: number }>()
/** The sign-in these debts belong to. A reply that left under an earlier one is no longer anybody's (`era`). */
let receiptEra = 0
export const inboxReceiptEra = (): number => receiptEra

export function retryInboxReceipt(key: string, error: unknown, again: () => void, era: number = receiptEra): void {
  if (era !== receiptEra) return
  const now = Date.now()
  for (const [spent, { spentAt }] of receiptRetries) if (spentAt !== undefined && now - spentAt > SPENT_DEBT_KEPT_MS) receiptRetries.delete(spent)
  const retry = receiptRetries.get(key) ?? { attempts: 0 }
  if (retry.timer || retry.spentAt !== undefined) return
  const delayMs = RECEIPT_RETRY_DELAYS_MS.at(retry.attempts)
  const err = error instanceof Error ? error.message : String(error)
  if (delayMs === undefined) {
    retry.spentAt = now
    log.error({ key, attempts: retry.attempts, err }, 'agent inbox receipt still failing; not said again until the next start')
    return
  }
  receiptRetries.set(key, retry)
  retry.attempts += 1
  retry.timer = setTimeout(() => {
    if (receiptRetries.get(key) !== retry) return
    retry.timer = undefined
    // A retry that throws stays owed; a row that is gone is its owner's to know, and its owner says nothing.
    try { again() } catch (failure) { retryInboxReceipt(key, failure, again, era) }
  }, delayMs)
  retry.timer.unref()
  log.warn({ key, attempt: retry.attempts, delayMs, err }, 'agent inbox receipt failed; said again after a delay')
}

/** This debt landed. */
export function clearInboxReceiptRetry(key: string): void {
  const retry = receiptRetries.get(key)
  if (retry?.timer) clearTimeout(retry.timer)
  receiptRetries.delete(key)
}

/** The account signs out: what its rows owed is not the next sign-in's. Its start says again whatever is still owed
 * (the session life's sweep of accepted, unsettled rows), each with a full count. */
export function forgetInboxReceiptDebts(): void {
  receiptEra += 1
  for (const key of [...receiptRetries.keys()]) clearInboxReceiptRetry(key)
}

export function resetInboxRetries(): void {
  for (const agentUserId of retries.keys()) clearInboxRetry(agentUserId)
  forgetInboxReceiptDebts()
}
