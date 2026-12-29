// This is a local, non-interactive command. Allow for a first launch under a Windows virus scan.
// The limit belongs to this command alone: it never times a thread resume or a history replay.
export const CODEX_CATALOG_TIMEOUT_MS = 5 * 60_000

export const CODEX_INITIALIZE_PROGRESS_MS = 120_000
// Each routing read is Codex's own 15 s wait: three of them and the two pauses are about 48 s, then the start fails
// (about a minute when Codex's sign-in step first spends one such wait of its own).
export const CODEX_ROUTING_ATTEMPTS = 3
export const CODEX_PREPARATION_PREFIX = '[gugu-codex-preparing] '

export function codexBackfillWaiting(error) {
  return /timed out waiting for state db backfill[\s\S]*?status:\s*running/i.test(String(error?.stderrTail ?? error?.message ?? ''))
}
export function parseCodexPreparation(line) {
  if (!line.startsWith(CODEX_PREPARATION_PREFIX)) return undefined
  try {
    const value = JSON.parse(line.slice(CODEX_PREPARATION_PREFIX.length))
    if (value === null) return null
    if (['preparing', 'history'].includes(value?.phase) && Number.isFinite(value.startedAt) && Number.isInteger(value.attempt) && value.attempt > 0) return value
  } catch { /* An unrelated or partial stderr line is not a preparation fact. */ }
  return undefined
}
function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('Codex preparation cancelled'))
    const abort = () => { clearTimeout(timer); reject(signal.reason ?? new Error('Codex preparation cancelled')) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}
/** Account discovery retries its read in place; only a backfill exit restarts the native process. */
export async function retryCodexPreparation(start, { stop = async () => {}, onProgress = () => {}, signal, wait = delay, retryDelayMs = 5_000, retryAccountRouting = false, random = Math.random } = {}) {
  const startedAt = Date.now()
  let phase = 'preparing'
  let routingDelayMs = 1_000
  try {
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted()
      const publish = () => onProgress({ phase, startedAt, attempt })
      publish()
      const progress = setTimeout(publish, CODEX_INITIALIZE_PROGRESS_MS)
      progress.unref?.()
      try {
        const result = await start()
        signal?.throwIfAborted()
        return result
      } catch (error) {
        clearTimeout(progress)
        if (signal?.aborted) throw signal.reason ?? error
        const routing = retryAccountRouting && error?.code === -32603 && error?.message === 'workspace routing discovery timed out'
        const backfill = !retryAccountRouting && codexBackfillWaiting(error)
        if (!backfill && !(routing && attempt < CODEX_ROUTING_ATTEMPTS)) throw error
        if (backfill) await stop()
        phase = routing ? 'preparing' : 'history'
        publish()
        const waitMs = routing ? routingDelayMs * (1 + random() * 0.25) : retryDelayMs
        if (routing) routingDelayMs *= 2
        await wait(waitMs, signal)
      } finally { clearTimeout(progress) }
    }
  } finally { onProgress(null) }
}
