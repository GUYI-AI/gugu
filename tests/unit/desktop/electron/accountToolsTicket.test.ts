import { beforeEach, describe, expect, test, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(_auth: unknown, _body: { action: string; session_id: string }, _signal: AbortSignal) => Promise<Record<string, unknown>>>(),
}))
vi.mock('../../../../apps/desktop/electron/model-access', () => ({ invokeAccountToolsTicket: invoke, invokeToolModelCatalog: vi.fn() }))
vi.mock('@gugu/core/cloud/optionalServices', () => ({ platformModelsEnabled: () => true }))

import { accountToolsTicket, resetAccountToolsTicketForTest } from '../../../../apps/desktop/electron/sessionpage/account-tools-ticket'

const owner = { userId: 'owner', accessToken: 'a' } as never
const other = { userId: 'other', accessToken: 'b' } as never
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
    expect(a).toMatchObject({ owner: 'owner', token: 'tok-1', relayUrl: 'https://relay.example.test', search: { model: 's', price_cny: 0.03 } })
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
    expect(theirs.owner).toBe('other')
    expect(theirs.id).not.toBe(mine.id)
    expect(invoke.mock.calls.map(([, body]) => body.action)).toEqual(['issue', 'issue'])
  })

  test('a malformed answer is refused', async () => {
    invoke.mockImplementation(async (_auth, body) => answer(body, { callable_routes: undefined }))
    await expect(accountToolsTicket(owner, signal())).rejects.toThrow('malformed')
  })
})
