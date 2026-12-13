/**
 * @@@one-retry-layer — postgrest-js retries a failed GET by itself (1/2/4 s sleeps, three times) under every read, where
 * nothing can cut it short. A read's retry is the fetch layer's one clock per read (SPEC §2.3), so the library's is off for
 * every builder these clients make: supabase-js 2.103 takes no `retry` option, but its PostgrestClient passes its own
 * `retry` to each builder and to each `.schema()` client it makes.
 */
export function withoutLibraryRetry<Client extends object>(client: Client): Client {
  (client as unknown as { rest: { retry?: boolean } }).rest.retry = false
  return client
}
