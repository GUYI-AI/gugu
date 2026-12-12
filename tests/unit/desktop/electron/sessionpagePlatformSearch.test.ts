import { beforeEach, describe, expect, test, vi } from 'vitest'

const { fetch, ticket } = vi.hoisted(() => ({
  fetch: vi.fn<(_url: string, _init: RequestInit) => Promise<Response>>(),
  ticket: vi.fn<(_auth: unknown, _signal: AbortSignal) => Promise<unknown>>(),
}))

vi.mock('@gugu/core/shared/egress', () => ({ egress: { fetch } }))
vi.mock('../../../../apps/desktop/electron/sessionpage/account-tools-ticket', () => ({
  accountToolsTicket: ticket, accountToolsAvailable: () => true,
}))

import { platformWebSearchForSession } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-search'

const auth = async () => ({ userId: 'owner', accessToken: 'test-token' })
const signal = () => new AbortController().signal
const holding = (fields: Record<string, unknown> = {}) => ticket.mockResolvedValue({
  id: 'ticket-id', owner: 'owner', token: 'fixture-token', relayUrl: 'https://staging.example.test',
  callableRoutes: { '/v1/alpha/search': ['glm-5.3'] }, search: { model: 'glm-5.3', price_cny: 0.03 }, spendBlocked: undefined,
  ...fields,
})

beforeEach(() => {
  vi.resetAllMocks()
})

describe('platform web search', () => {
  test('searches with the account search model on the account ticket and echoes model and price', async () => {
    holding()
    fetch.mockResolvedValue(Response.json({ output: 'fixture search result\n' }))
    const search = platformWebSearchForSession('session-id')
    expect(search.available()).toBe(true)
    const answer = await search.run('test search', auth, signal())
    expect(JSON.parse(answer)).toEqual({ model: 'glm-5.3', price_cny: 0.03, results: 'fixture search result\n' })
    const [url, request] = fetch.mock.calls[0]!
    expect(url).toBe('https://staging.example.test/v1/alpha/search')
    expect(request).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer fixture-token' }, redirect: 'error' })
    expect(JSON.parse(String(request.body))).toEqual({ id: 'session-id', model: 'glm-5.3', commands: { search_query: [{ q: 'test search' }] } })
  })

  test.each([
    { search: null },
    { callableRoutes: {} },
    { callableRoutes: { '/v1/alpha/search': ['another-model'] } },
  ])('without a callable search model it is refused before any request: %j', async (fields) => {
    holding(fields)
    await expect(platformWebSearchForSession('session-id').run('q', auth, signal())).rejects.toThrow('This account has no web search model')
    expect(fetch).not.toHaveBeenCalled()
  })

  test('an account with no credit to spend hears the gateway\'s sentence before anything is sent', async () => {
    holding({ spendBlocked: '咕咕积分不足。' })
    await expect(platformWebSearchForSession('session-id').run('q', auth, signal())).rejects.toThrow(/^咕咕积分不足。$/)
    expect(fetch).not.toHaveBeenCalled()
  })
})
