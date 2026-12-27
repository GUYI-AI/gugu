import { beforeEach, describe, expect, test, vi } from 'vitest'

const { fetch, issue, media } = vi.hoisted(() => ({
  fetch: vi.fn<(_url: string, _init?: RequestInit) => Promise<Response>>(),
  issue: vi.fn<(_auth: unknown, _body: { action: string; session_id: string }, _signal: AbortSignal) => Promise<Record<string, unknown>>>(),
  media: vi.fn<(_auth: unknown, _body: Record<string, unknown>, _signal: AbortSignal) => Promise<Record<string, unknown>>>(),
}))
vi.mock('@gugu/core/shared/egress', () => ({ egress: { fetch } }))
vi.mock('../../../../apps/desktop/electron/model-access', () => ({
  invokeAccountToolsTicket: issue, invokeMediaModelAccess: media, invokeToolModelCatalog: vi.fn(),
}))
vi.mock('@gugu/core/cloud/optionalServices', () => ({ platformModelsEnabled: () => true }))

import { resetAccountToolsTicketForTest } from '../../../../apps/desktop/electron/sessionpage/account-tools-ticket'
import { platformWebSearchForSession } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-search'
import { platformVideoGeneration } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-video'

const auth = async () => ({ userId: 'owner', accessToken: `h.${Buffer.from(JSON.stringify({ sub: 'owner', session_id: 'login-1' })).toString('base64url')}.s` })
const signal = () => new AbortController().signal
let issued = 0
const answer = (body: { session_id: string }) => ({
  session_id: body.session_id, expires_at: new Date(Date.now() + 4 * 3_600_000).toISOString(),
  renew_at: new Date(Date.now() + 3_600_000).toISOString(), token: `tok-${++issued}`, relay_url: 'https://relay.example.test/',
  callable_routes: { '/v1/alpha/search': ['s'], '/v1/videos': ['v'] }, search: { model: 's', price_cny: 0.03 },
})
const sentWith = () => fetch.mock.calls.map(([, init]) => (init!.headers as Record<string, string>).Authorization)
const search = () => platformWebSearchForSession('session').run('query', auth, signal())

beforeEach(() => {
  vi.resetAllMocks()
  resetAccountToolsTicketForTest()
  issued = 0
  issue.mockImplementation(async (_auth, body) => answer(body))
})

describe('a ticket the service ended before renew_at', () => {
  test('a gateway 401 sends the call once more on a newly issued ticket', async () => {
    fetch.mockResolvedValueOnce(new Response('{}', { status: 401 })).mockResolvedValueOnce(Response.json({ output: 'found' }))
    await expect(search()).resolves.toContain('found')
    expect(sentWith()).toEqual(['Bearer tok-1', 'Bearer tok-2'])
    expect(issue.mock.calls.map(([, body]) => body.action)).toEqual(['issue', 'issue'])
  })

  test('when the account may not have another, the service\'s own refusal is what the agent reads', async () => {
    fetch.mockResolvedValue(new Response('{}', { status: 401 }))
    issue.mockImplementationOnce(async (_auth, body) => answer(body))
      .mockRejectedValueOnce(Object.assign(new Error('the team limit, as the service words it'), { reason: 'credits_exhausted' }))
    await expect(search()).rejects.toThrow('the team limit, as the service words it')
    expect(fetch).toHaveBeenCalledOnce()
  })

  test('a second 401 is reported, not retried again', async () => {
    fetch.mockImplementation(async () => new Response('{}', { status: 401 }))
    await expect(search()).rejects.toThrow('HTTP 401')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  test('a video submission the service turns away for its ticket is submitted on a new one, under the same call id', async () => {
    media.mockRejectedValueOnce(Object.assign(new Error('Active video model session required'), { reason: 'session_not_found' }))
      .mockResolvedValueOnce({ jobId: 'job', status: 'completed', artifact: {} })
    await expect(platformVideoGeneration().run({ chatId: 'room', callId: 'call', prompt: 'a fox', durationSeconds: 5 }, auth, signal()))
      .rejects.toThrow('no valid published file')
    const bodies = media.mock.calls.map(([, body]) => body)
    expect(bodies).toHaveLength(2)
    expect(bodies[1]!.session_id).not.toBe(bodies[0]!.session_id)
    expect(bodies[1]!.call_id).toBe(bodies[0]!.call_id)
  })
})
