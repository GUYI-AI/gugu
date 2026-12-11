// @vitest-environment jsdom
// @@@no-expired-token — a data request never leaves with the published session's token once that session is past its
// local-clock expiry: it joins the coordinator's one renewal and goes out with the new token, or fails without leaving.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { authBoundedFetch, setRejectedAccessTokenRecovery } from '../../../../apps/desktop/src/lib/authBoundedFetch'
import { withoutLibraryRetry } from '../../../../apps/desktop/src/lib/account/withoutLibraryRetry'
import { resetAuthSessionBoundary } from '../../../../apps/desktop/src/lib/authSessionLoss'
import { publishRendererSession } from '../../../../apps/desktop/src/lib/sessionPublication'

const tokenOf = (name: string, exp: number) => 'fixture.' + Buffer.from(JSON.stringify({ sub: 'test-user', role: 'authenticated', exp, name })).toString('base64url') + '.synthetic'
const now = () => Math.floor(Date.now() / 1000)
const publish = (access_token: string, expires_at: number) =>
  publishRendererSession('SIGNED_IN', { access_token, expires_at, refresh_token: 'r', user: { id: 'test-user' } } as unknown as Session)
afterEach(() => { setRejectedAccessTokenRecovery(null); publishRendererSession('SIGNED_OUT', null); resetAuthSessionBoundary(); vi.unstubAllGlobals() })

function fixture(recovered: string | null) {
  const sent: string[] = []
  const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Headers(init?.headers).get('Authorization') ?? '')
    return new Response('[]')
  })
  vi.stubGlobal('fetch', fetch)
  const recovery = vi.fn(async () => recovered)
  setRejectedAccessTokenRecovery(recovery)
  let current = ''
  // As the product's data clients are built (supabase.ts): no library retry under the read's own clock.
  const client = withoutLibraryRetry(createGuguSupabaseClient({ url: 'https://db.example.test', anonKey: 'anon', accessToken: async () => current, wrapFetch: () => authBoundedFetch }))
  return { sent, recovery, client, use: (token: string) => { current = token } }
}

describe('a data request and an expired session', () => {
  it('waits for the one renewal and goes out with the new token, never the expired one', async () => {
    const expired = tokenOf('old', now() - 100), fresh = tokenOf('new', now() + 3600)
    const h = fixture(fresh)
    publish(expired, now() - 100); h.use(expired)
    const reads = await Promise.all([h.client.from('chats').select('*'), h.client.rpc('list_rows', {})])
    expect(reads.map(read => read.error)).toEqual([null, null])
    expect(h.sent).toEqual([`Bearer ${fresh}`, `Bearer ${fresh}`])
    expect(h.recovery).toHaveBeenCalledWith(expired)
  })

  it('fails without leaving when no renewal can land now', async () => {
    const expired = tokenOf('old', now() - 100)
    const h = fixture(null)
    publish(expired, now() - 100); h.use(expired)
    const { error } = await h.client.from('chats').select('*')
    expect(error?.message).toMatch(/expired/)
    expect(h.sent).toEqual([])
  })

  it('reads expiry on the local clock: a token whose server-stamped exp has passed goes out while its session is current', async () => {
    const skewed = tokenOf('skewed', now() - 7200)
    const h = fixture(null)
    publish(skewed, now() + 3000); h.use(skewed)
    expect((await h.client.from('chats').select('*')).error).toBeNull()
    expect(h.sent).toEqual([`Bearer ${skewed}`])
    expect(h.recovery).not.toHaveBeenCalled()
  })
})
