// @@@one-retry-layer: a read through the renderer's data clients fails at once when the network is down, so the read's
// own clock is the only retry (SPEC §2.3). postgrest-js would otherwise sleep 1/2/4 s and send it three more times
// under every GET, where nothing can cut it short (a head read that failed just before the network came back held the
// revision drain for a second).
import { expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

it('every GET built from a client without library retry fails once: from, schema().from, rpc', async () => {
  vi.useFakeTimers()
  const fetchMock = vi.fn(async (): Promise<Response> => { throw new TypeError('Failed to fetch') })
  const { withoutLibraryRetry } = await import('../../../../apps/desktop/src/lib/account/withoutLibraryRetry')
  const client = withoutLibraryRetry(createClient('https://db.example.test', 'anon', { global: { fetch: fetchMock }, auth: { persistSession: false, autoRefreshToken: false } }))
  const reads = [
    client.from('users').select('id'),
    client.schema('chat').from('account_revision_heads').select('revision').maybeSingle(),
    client.rpc('list_rows', {}, { get: true }),
  ].map(read => Promise.resolve(read).then(answer => answer.error ? 'failed' : 'answered', () => 'failed'))
  await vi.advanceTimersByTimeAsync(0)
  // A library retry would still be asleep here: the read neither answered nor failed.
  await expect(Promise.all(reads.map(read => Promise.race([read, Promise.resolve('still pending')])))).resolves.toEqual(['failed', 'failed', 'failed'])
  expect(fetchMock).toHaveBeenCalledTimes(3)
  vi.useRealTimers()
})

// The switch lives in one place: every renderer data client (the ones reading with the published access token) is made
// through it. A new data client made without it would bring the library retry back under its reads.
it('every renderer data client is made without library retry', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../../../../apps/desktop/src/lib/supabase.ts', import.meta.url), 'utf8')
  const dataClients = source.match(/createGuguSupabaseClient\(\{\s*(schema: '\w+',\s*)?accessToken: mainAccessToken/g) ?? []
  const wrapped = source.match(/withoutLibraryRetry\(createGuguSupabaseClient\(\{\s*(schema: '\w+',\s*)?accessToken: mainAccessToken/g) ?? []
  expect(dataClients.length).toBe(3)
  expect(wrapped.length).toBe(dataClients.length)
})
