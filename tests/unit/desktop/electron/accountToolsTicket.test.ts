import { beforeEach, describe, expect, test, vi } from 'vitest'

const { invoke, catalog } = vi.hoisted(() => ({
  catalog: vi.fn<(_auth: unknown, _modalities: readonly string[], _signal: AbortSignal) => Promise<Record<string, unknown>>>(),
  invoke: vi.fn<(_auth: unknown, _body: { action: string; session_id: string }, _signal: AbortSignal) => Promise<Record<string, unknown>>>(),
}))
vi.mock('../../../../apps/desktop/electron/model-access', () => ({ invokeAccountToolsTicket: invoke, invokeToolModelCatalog: catalog }))
vi.mock('@gugu/core/cloud/optionalServices', () => ({ platformModelsEnabled: () => true }))

import { accountToolsTicket, listAccountToolModels, resetAccountToolsTicketForTest } from '../../../../apps/desktop/electron/sessionpage/account-tools-ticket'

// An access token as GoTrue signs it: `sub` is the person, `session_id` the login.
const token = (sub: string, login: string) => `h.${Buffer.from(JSON.stringify({ sub, session_id: login })).toString('base64url')}.s`
const owner = { userId: 'owner', accessToken: token('owner', 'login-1') } as never
const other = { userId: 'other', accessToken: token('other', 'login-2') } as never
const signal = () => new AbortController().signal
const HOUR = 3_600_000
const answer = (body: { session_id: string }, fields: Record<string, unknown> = {}) => ({
  session_id: body.session_id, expires_at: new Date(Date.now() + 4 * HOUR).toISOString(),
  renew_at: new Date(Date.now() + HOUR).toISOString(), token: 'tok-1', relay_url: 'https://relay.example.test/',
  callable_routes: { '/v1/videos': ['v'] }, search: { model: 's', price_cny: 0.03 }, ...fields,
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
  resetAccountToolsTicketForTest()
})

describe('account tools ticket', () => {
  test('issued once on first use; concurrent callers share one request; held until renew_at', async () => {
    invoke.mockImplementation(async (_auth, body) => answer(body))
    const [a, b] = await Promise.all([accountToolsTicket(owner, signal()), accountToolsTicket(owner, signal())])
    expect(a).toBe(b)
    expect(invoke).toHaveBeenCalledOnce()
    expect(invoke.mock.calls[0]![1].action).toBe('issue')
    expect(a).toMatchObject({ login: 'login-1', token: 'tok-1', relayUrl: 'https://relay.example.test', search: { model: 's', price_cny: 0.03 } })
    await accountToolsTicket(owner, signal())
    expect(invoke).toHaveBeenCalledOnce()
  })

  test('past renew_at it renews the same ticket and keeps its token', async () => {
    invoke.mockImplementationOnce(async (_auth, body) => answer(body, { renew_at: new Date(Date.now() - 1).toISOString() }))
    const first = await accountToolsTicket(owner, signal())
    invoke.mockImplementationOnce(async (_auth, body) => answer(body, { token: undefined }))
    const renewed = await accountToolsTicket(owner, signal())
    expect(invoke.mock.calls[1]![1]).toEqual({ action: 'renew', session_id: first.id })
    expect(renewed).toMatchObject({ id: first.id, token: 'tok-1' })
  })

  test('a ticket the service ended is issued again under a new id; another failure is said', async () => {
    invoke.mockImplementationOnce(async (_auth, body) => answer(body, { renew_at: new Date(Date.now() - 1).toISOString() }))
    const first = await accountToolsTicket(owner, signal())
    invoke.mockRejectedValueOnce(Object.assign(new Error('ended'), { reason: 'session_ended' }))
    invoke.mockImplementationOnce(async (_auth, body) => answer(body, { renew_at: new Date(Date.now() - 1).toISOString() }))
    const second = await accountToolsTicket(owner, signal())
    expect(invoke.mock.calls.map(([, body]) => body.action)).toEqual(['issue', 'renew', 'issue'])
    expect(second.id).not.toBe(first.id)
    invoke.mockRejectedValueOnce(Object.assign(new Error('gateway down'), { reason: 'upstream_unavailable' }))
    await expect(accountToolsTicket(owner, signal())).rejects.toThrow('gateway down')
  })

  test('another login gets its own ticket', async () => {
    invoke.mockImplementation(async (_auth, body) => answer(body))
    const mine = await accountToolsTicket(owner, signal())
    const theirs = await accountToolsTicket(other, signal())
    expect(theirs.login).toBe('login-2')
    expect(theirs.id).not.toBe(mine.id)
    expect(invoke.mock.calls.map(([, body]) => body.action)).toEqual(['issue', 'issue'])
  })

  test('signing in again, even as the same person, gets a new ticket: the old one was revoked with its login', async () => {
    invoke.mockImplementation(async (_auth, body) => answer(body))
    const before = await accountToolsTicket(owner, signal())
    const again = { userId: 'owner', accessToken: token('owner', 'login-3') } as never
    const after = await accountToolsTicket(again, signal())
    expect(after.id).not.toBe(before.id)
    expect(after.login).toBe('login-3')
    expect(invoke.mock.calls.map(([, body]) => body.action)).toEqual(['issue', 'issue'])
  })

  test('a sign-in whose token names no login session is refused, not given a ticket', async () => {
    await expect(accountToolsTicket({ userId: 'owner', accessToken: 'not-a-jwt' } as never, signal())).rejects.toThrow('no login session')
    expect(invoke).not.toHaveBeenCalled()
  })

  test('a malformed answer is refused', async () => {
    invoke.mockImplementation(async (_auth, body) => answer(body, { callable_routes: undefined }))
    await expect(accountToolsTicket(owner, signal())).rejects.toThrow('malformed')
  })

  test('lists the catalog\'s models for the kinds asked: what each makes, its price, and one default per kind', async () => {
    catalog.mockResolvedValue({
      max_price_cny: 1,
      models: [
        { id: 'img-member', display_name: 'Member', enabled: true, requires_membership: true, output_modalities: ['image'], pricing: { price_cny: 0.2 } },
        { id: 'img-a', display_name: 'A', enabled: true, output_modalities: ['image'], pricing: { price_cny: 0.16, price_basis: '1024x1024' } },
        { id: 'img-b', enabled: true, output_modalities: ['image'], pricing: { price_cny: 0.3 } },
        { id: 'vid-a', enabled: true, output_modalities: ['video'], pricing: { price_cny: null } },
        { id: 'off', enabled: false, output_modalities: ['video'] },
      ],
    })
    const provider = { getAuth: async () => owner } as never
    const listed = await listAccountToolModels(provider, ['image', 'video'])
    expect(catalog.mock.calls[0]![1]).toEqual(['image', 'video'])
    expect(listed).toEqual({
      max_price_cny: 1,
      models: [
        { id: 'img-member', name: 'Member', output_modalities: ['image'], price_cny: 0.2, requires_membership: true },
        { id: 'img-a', name: 'A', output_modalities: ['image'], price_cny: 0.16, price_basis: '1024x1024', default: true },
        { id: 'img-b', name: 'img-b', output_modalities: ['image'], price_cny: 0.3 },
        { id: 'vid-a', name: 'vid-a', output_modalities: ['video'], price_cny: null, default: true },
      ],
    })
  })
})
