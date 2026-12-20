import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { egress, type EgressFetchInit } from '@gugu/core/shared/egress'
import { makeIdentityClient, onElectronAccessTokenExpired } from '../../../../apps/desktop/electron/supabase'

vi.mock('electron', () => ({ app: { getLocale: () => 'en-US' } }))

const DEVICE = 'feb69a88-23d1-4ab0-9d1b-62b5087fca61'
const agents: (string | null)[] = []
const answers: Response[] = []
beforeEach(() => {
  vi.stubEnv('GUGU_APP_VERSION', '0.3.30')
  agents.length = 0
  answers.length = 0
  vi.spyOn(egress, 'fetch').mockImplementation(async (input, init?: EgressFetchInit) => {
    agents.push(new Request(input, init).headers.get('user-agent'))
    const response = answers.shift()
    if (!response) throw new Error('Unexpected request')
    return response
  })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function presence(client: ReturnType<typeof makeIdentityClient>) {
  return client.from('gugu_devices').update({ status: 'online' }, { count: 'exact' }).eq('device_id', DEVICE)
}

it('says which desktop build sends the device writes', async () => {
  answers.push(new Response(null, { status: 204 }))
  await presence(makeIdentityClient('fixture-token'))
  expect(agents).toEqual(['gugu/0.3.30'])
})

it('reports the token the backend refused as expired, and nothing else', async () => {
  const expired = vi.fn()
  const stop = onElectronAccessTokenExpired(expired)
  answers.push(
    Response.json({ code: 'PGRST303', details: null, hint: null, message: 'JWT expired' }, { status: 401 }),
    Response.json({ code: '42501', details: null, hint: null, message: 'permission denied' }, { status: 403 }),
  )
  const client = makeIdentityClient('fixture-token')
  expect((await presence(client)).error?.code).toBe('PGRST303')
  expect((await presence(client)).error?.code).toBe('42501')
  stop()
  expect(expired).toHaveBeenCalledExactlyOnceWith('fixture-token')
})
