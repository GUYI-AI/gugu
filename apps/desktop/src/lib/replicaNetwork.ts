/** Per read, not per client: requests created after an await still belong to the same query. */
export function replicaNetwork(signal: AbortSignal) {
  return {
    // Services that already bind the signal themselves (including the sticker account boundary).
    signal,
    postgrest<T>(query: { abortSignal(signal: AbortSignal): T }) {
      signal.throwIfAborted()
      return query.abortSignal(signal)
    },
  }
}
