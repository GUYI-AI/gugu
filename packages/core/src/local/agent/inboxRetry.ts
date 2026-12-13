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
 * Something the host owes the cloud about a row it holds failed (a network error or a 5xx): the read receipt of a row
 * its agent accepted, or the close of a row that will never arrive. It is said again with backoff, by the row's owner
 * (`again`), NOT BY PULLING: a closed row is never pulled again, so a retry that waited for a pull would wait forever.
 * Its own count, cleared only when one lands. Bounded; after the last round the host's next start says it.
 */
const RECEIPT_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 16_000]
const receiptRetries = new Map<string, Retry & { again: Set<() => void> }>()

export function retryInboxReceipt(agentUserId: string, error: unknown, again: () => void): void {
  const retry = receiptRetries.get(agentUserId) ?? { attempts: 0, again: new Set() }
  receiptRetries.set(agentUserId, retry)
  retry.again.add(again)
  // Several rows failing in one round share one timer.
  if (retry.timer) return
  const delayMs = RECEIPT_RETRY_DELAYS_MS.at(retry.attempts)
  const err = error instanceof Error ? error.message : String(error)
  if (delayMs === undefined) {
    retry.again.clear()
    log.error({ agentUserId, attempts: retry.attempts, err }, 'agent inbox receipt still failing; not said again until the next start')
    return
  }
  retry.attempts += 1
  retry.timer = setTimeout(() => {
    if (receiptRetries.get(agentUserId) !== retry) return
    retry.timer = undefined
    const owed = [...retry.again]
    retry.again.clear()
    // Each row on its own: one whose session is gone throws, is dropped (nothing is owed for it any more) and must
    // not keep the others from being said.
    for (const say of owed) {
      try { say() } catch (error) {
        log.warn({ agentUserId, err: error instanceof Error ? error.message : String(error) }, 'agent inbox receipt owed by a row that is gone; dropped')
      }
    }
  }, delayMs)
  retry.timer.unref()
  log.warn({ agentUserId, attempt: retry.attempts, delayMs, err }, 'agent inbox receipt failed; said again after a delay')
}

/** One landed. What other rows still owe stays owed: ONE ROW'S SUCCESS SAYS NOTHING ABOUT ANOTHER ROW'S FAILURE. */
export function clearInboxReceiptRetry(agentUserId: string): void {
  if (!receiptRetries.get(agentUserId)?.again.size) dropInboxReceiptRetry(agentUserId)
}

function dropInboxReceiptRetry(agentUserId: string): void {
  const retry = receiptRetries.get(agentUserId)
  if (retry?.timer) clearTimeout(retry.timer)
  receiptRetries.delete(agentUserId)
}

export function resetInboxRetries(): void {
  for (const agentUserId of retries.keys()) clearInboxRetry(agentUserId)
  for (const agentUserId of receiptRetries.keys()) dropInboxReceiptRetry(agentUserId)
}
