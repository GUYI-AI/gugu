/**
 * The sentence an import failure says, verbatim (a main-process error arrives with its own message, @@@ipc-error): a
 * leading `Error:` (as `String(error)` writes it) is dropped. It is the **raw diagnostic**, not translated (main's reason
 * code `<code>:<name>` is turned into words by import-error-copy after it); only an empty sentence falls back to the
 * caller's label. The fallback is chrome, so the caller takes it from the catalog: this function stays pure.
 */
export function humanizeRpcError(error: unknown, unknownLabel: string): string {
  const raw = error instanceof Error ? error.message : String(error);
  const withoutErrorPrefix = raw.replace(/^(Error:\s*)+/, '').trim();
  return withoutErrorPrefix || unknownLabel;
}
