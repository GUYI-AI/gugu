import { beforeEach, describe, expect, test, vi } from 'vitest'

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn<(_url: string, _init: RequestInit) => Promise<Response>>() }))
vi.mock('@gugu/core/shared/egress', () => ({ egress: { fetch } }))
vi.mock('@gugu/core/cloud/config', () => ({ getSupabaseUrl: () => 'https://service.example.test', getSupabaseAnonKey: () => 'anon' }))
vi.mock('@gugu/core/cloud/optionalServices', () => ({ capabilityOffered: async () => true, platformModelsEnabled: () => true }))

import { resetAccountToolsTicketForTest } from '../../../../apps/desktop/electron/sessionpage/account-tools-ticket'
import { platformWebSearchForSession } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-search'
import { platformVideoGeneration } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-video'

const { edition } = await import('@gugu/edition/main')

const auth = async () => ({ userId: 'owner', accessToken: `h.${Buffer.from(JSON.stringify({ sub: 'owner', session_id: 'login-1' })).toString('base64url')}.s` })
const signal = () => new AbortController().signal
/** The body model-access refuses a login ticket with: `error` is a sentence, the codes sit beside it. */
const refused = () => Response.json({ reason: 'credits_exhausted', reason_code: 'limit_code', error: 'the service\'s sentence' }, { status: 402 })
const issued = (init: RequestInit) => Response.json({
  session_id: (JSON.parse(String(init.body)) as { session_id: string }).session_id,
  expires_at: new Date(Date.now() + 4 * 3_600_000).toISOString(), renew_at: new Date(Date.now() + 3_600_000).toISOString(),
  token: 'tok', relay_url: 'https://relay.example.test/', callable_routes: { '/v1/alpha/search': ['s'], '/v1/videos': ['v'] },
  search: { model: 's', price_cny: 0.03 },
})
const video = () => platformVideoGeneration().run({ chatId: 'room', callId: 'call', prompt: 'a fox', durationSeconds: 5 }, auth, signal())

beforeEach(() => {
  vi.resetAllMocks()
  vi.restoreAllMocks()
  resetAccountToolsTicketForTest()
  // An edition with a payer: it reads the codes the refusal arrived with.
  vi.spyOn(edition.funding, 'stop').mockImplementation((error) => {
    const { code, reason_code } = error as { code?: unknown; reason_code?: unknown }
    return code === 'credits_exhausted' && reason_code === 'limit_code'
      ? { reason: 'team-monthly-cap-reached', reasonCode: reason_code, message: refused => refused ?? 'run out' }
      : null
  })
})

describe('account tools when the payer\'s allowance stops them', () => {
  test('a refused ticket is said in the edition\'s words, to every tool that needs it', async () => {
    fetch.mockImplementation(async () => refused())
    await expect(platformWebSearchForSession('session').run('query', auth, signal())).rejects.toThrow(/^run out$/)
    await expect(video()).rejects.toThrow(/^run out$/)
  })

  test('a video submission refused on its price says it of this request', async () => {
    fetch.mockImplementationOnce(async (_url, init) => issued(init)).mockImplementationOnce(async () => refused())
    await expect(video()).rejects.toThrow(/^this-request$/)
  })
})
