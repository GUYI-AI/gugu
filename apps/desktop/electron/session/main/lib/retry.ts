import { log } from './logger';

type RetryOptions = {
  /** Maximum number of attempts (default: 3). */
  maxAttempts?: number;
  /** Initial delay in ms before the first retry (default: 1000). */
  initialDelayMs?: number;
  /** Maximum delay in ms between retries (default: 30_000). */
  maxDelayMs?: number;
  /** When provided, aborts retrying immediately when the signal is triggered. */
  signal?: AbortSignal;
};

// Octokit normalizes response header names to lowercase.
function retryAfterMs(error: unknown, status: number | undefined): number | undefined {
  if (status !== 429 && status !== 403) return undefined;
  const headers = (error as { response?: { headers?: Record<string, string> } }).response?.headers;
  const seconds = headers?.['retry-after'];
  return seconds && /^\d+$/.test(seconds) ? Number(seconds) * 1_000 : undefined;
}

/** Retry transient failures with backoff. Only retry a 403 with an explicit retry window. */
export async function withRetry<T>(fn: () => Promise<T>, opts?: RetryOptions): Promise<T> {
  const { maxAttempts = 3, initialDelayMs = 1_000, maxDelayMs = 30_000, signal } = opts ?? {};

  let attempt = 0;
  let delay = initialDelayMs;

  for (;;) {
    try {
      return await fn();
    } catch (err: unknown) {
      attempt++;

      const status = (err as { status?: number })?.status;
      const retryAfter = retryAfterMs(err, status);
      const isRetryable = status === undefined || status === 429 || status >= 500 || retryAfter !== undefined;
      const wait = Math.max(delay, retryAfter ?? 0);

      if (!isRetryable || (retryAfter ?? 0) > maxDelayMs || attempt >= maxAttempts || signal?.aborted) {
        throw err;
      }

      log.warn('withRetry: retrying after error', { attempt, status, delay: wait });
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer);
          reject(err);
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, wait);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      delay = Math.min(delay * 2, maxDelayMs);
    }
  }
}
