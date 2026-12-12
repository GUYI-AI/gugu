// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { creditDecimal } from '@gugu/core/billing/creditAmount'
import { authBoundedFetch, setRejectedAccessTokenRecovery } from '@/lib/authBoundedFetch'
import { keepAuthSessionBoundary, resetAuthSessionBoundary } from '@/lib/authSessionLoss'
import { publishRendererSession } from '@/lib/sessionPublication'
import { createTeamApi } from '@/session/shared/team/api'
import { teamHttpTransport } from '@/features/team/runtime'
import { teamContext, teamSignIn } from '../../fixtures/teamEdition'

function token(stamp: string) {
  return 'fixture.' + Buffer.from(JSON.stringify({ sub: 'team-person-lin', role: 'authenticated', stamp })).toString('base64url') + '.synthetic'
}
function publish(access = token('current')) {
  const { session } = teamSignIn('admin')
  publishRendererSession('SIGNED_IN', { ...session, access_token: access, user: { ...session.user, app_metadata: {
    gugu_account_kind: 'team_member', gugu_team_id: 'team-ming', gugu_member_id: 'member-lin',
  } } })
  keepAuthSessionBoundary()
}
const setCap = () => createTeamApi(teamHttpTransport).setCaps([
  { member_id: 'member-xu', cap_credits: creditDecimal('0'), expected_revision: 19 },
], 'fixture-new-intent', { actor: teamContext('admin') })
afterEach(() => {
  publishRendererSession('SIGNED_OUT', null)
  setRejectedAccessTokenRecovery(null)
  resetAuthSessionBoundary()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('dispatches one signed cap POST without redirects even when token renewal succeeds, while a standard read still retries', async () => {
  publish()
  const reissued = token('renewed')
  const recover = vi.fn(async () => { publish(reissued); return reissued })
  setRejectedAccessTokenRecovery(recover)
  const wire = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify({ error: { code: 'dependency_unavailable' } }), { status: 401, headers: { 'Content-Type': 'application/json' } }))
  vi.stubGlobal('fetch', wire)
  await expect(setCap()).rejects.toMatchObject({ code: 'dependency_unavailable' })
  await vi.waitFor(() => expect(recover).toHaveBeenCalledTimes(1))
  expect(wire).toHaveBeenCalledTimes(1)
  const [url, init] = wire.mock.calls[0]!
  expect(new URL(String(url)).pathname).toBe('/functions/v1/team-billing')
  expect(init?.method).toBe('POST')
  expect(init?.redirect).toBe('error')
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + token('current'))
  expect(JSON.parse(String(init?.body))).toEqual({
    action: 'set_caps', members: [{ member_id: 'member-xu', cap_credits: '0', expected_revision: 19 }], idempotency_key: 'fixture-new-intent',
  })
  const read = vi.fn(async (_input: RequestInfo | URL, request?: RequestInit) =>
    new Response(null, { status: new Headers(request?.headers).get('authorization') === 'Bearer ' + reissued ? 200 : 401 }))
  expect((await authBoundedFetch('https://db.example.test/rest/v1/messages_view', { headers: { Authorization: 'Bearer ' + token('current') } }, read)).status).toBe(200)
  expect(read.mock.calls.map(([, opts]) => opts?.redirect)).toEqual([undefined, undefined])
})

it.each([503, 200])('does not repeat a cap dispatch after an unavailable or malformed acknowledgement (%i)', async status => {
  publish()
  const wire = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    new Response('not JSON', { status, headers: { 'Content-Type': 'application/json' } }))
  vi.stubGlobal('fetch', wire)
  await expect(setCap()).rejects.toBeInstanceOf(Error)
  expect(wire).toHaveBeenCalledTimes(1)
})


it('keeps the original signed 30-second deadline without repeating an unanswered POST', async () => {
  publish()
  const deadline = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  const wire = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
  }))
  vi.stubGlobal('fetch', wire)
  const sent = expect(setCap()).rejects.toBeInstanceOf(Error)
  await vi.waitFor(() => expect(wire).toHaveBeenCalledOnce())
  expect(timeout).toHaveBeenCalledWith(30_000)
  deadline.abort(new DOMException('fixture transport deadline', 'TimeoutError'))
  await sent
  expect(wire).toHaveBeenCalledOnce()
})

it('acknowledges a valid one-seat receipt only when the intended financial revision and decimal match', async () => {
  publish()
  const result = { member_id: 'member-xu', cap_credits: '0.00000000', used_credits: '24', revision: 20, stop_reason: null }
  const wire = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ ok: true, data: { members: [result] } }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }))
  vi.stubGlobal('fetch', wire)
  expect((await setCap()).members[0]?.revision).toBe(20)
  expect(wire).toHaveBeenCalledOnce()
  result.revision = 21
  await expect(setCap()).rejects.toMatchObject({ code: 'invalid_response' })
  expect(wire).toHaveBeenCalledTimes(2)
})
