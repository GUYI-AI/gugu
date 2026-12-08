// @@@read-ledger — every backend read records who asked for it. A test can then say "no read without a reader"
// (sync refactor SPEC §4: a cell nobody reads sends no request), and the product can dump the ledger.
//
// TRANSITIONAL: until the cell model knows which screen reads each cell, the read sites name their reader here by
// hand. As each module moves into the model, its labels are absorbed by the cells' own reader bookkeeping and removed;
// the final refactor PR keeps one of the two, not both.
//
// The reader travels on the request's AbortSignal: supabase-js awaits the access token before it calls our fetch,
// so nothing synchronous survives from the call site to the fetch entry, while the signal does.
const readers = new WeakMap<AbortSignal, string>()

export type ReadEntry = { at: number; reader: string; method: string; target: string }
const LIMIT = 5000
const entries: ReadEntry[] = []

/** A signal that carries `reader` and follows `signal` (when given). Pass it to the read's `.abortSignal()`. */
export function readerSignal(reader: string, signal?: AbortSignal): AbortSignal {
  // A signal of its own (the label must not land on the caller's signal, which other reads share) that follows `signal`.
  // Not AbortSignal.any: Android WebView before 116 has none.
  const controller = new AbortController()
  if (signal?.aborted) controller.abort(signal.reason)
  else signal?.addEventListener('abort', () => controller.abort(signal.reason), { once: true })
  readers.set(controller.signal, reader)
  return controller.signal
}

function target(url: string): string {
  try {
    const path = new URL(url).pathname
    for (const [prefix, kind] of [['/rest/v1/rpc/', 'rpc:'], ['/rest/v1/', 'table:'], ['/auth/v1/', 'auth:'], ['/functions/v1/', 'fn:'], ['/storage/v1/', 'storage:']] as const) {
      if (path.startsWith(prefix)) return kind + path.slice(prefix.length).split('/')[0]
    }
    return path
  } catch { return url }
}

/** Called once per request at the fetch entry. */
export function noteRead(url: string, method: string, signal: AbortSignal | null | undefined): void {
  entries.push({ at: Date.now(), reader: (signal && readers.get(signal)) ?? 'unlabeled', method, target: target(url) })
  if (entries.length > LIMIT) entries.splice(0, entries.length - LIMIT)
}

export function readLedger(): readonly ReadEntry[] {
  return entries.slice()
}

// The product-side dump: a test rig reads it over CDP.
const dumpHost = globalThis as { __guguReadLedger?: () => readonly ReadEntry[] }
dumpHost.__guguReadLedger = readLedger
