// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { teamApi } from '../../../apps/desktop/src/features/team/runtime'

const requests = vi.hoisted(() => [] as Request[])

vi.mock('../../../apps/desktop/src/lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js')
  const dataClient = createClient('http://127.0.0.1:1', 'fixture', {
    accessToken: async () => 'scoped-actor',
    global: { fetch: async (url, init) => {
      requests.push(new Request(url, init))
      return Response.json({ code: '42501', message: 'denied' }, { status: 403 })
    } },
  })
  return { dataClient }
})

it('sends the signed-in organization RPC once with the team profile and preserves refusal', async () => {
  await expect(teamApi.departments()).rejects.toMatchObject({ code: 'not_authorized' })
  expect(requests).toHaveLength(1)
  const [request] = requests
  expect(new URL(request!.url).pathname).toBe('/rest/v1/rpc/team_org_tree')
  expect(request!.method).toBe('POST')
  expect(request!.headers.get('content-profile')).toBe('cloud_team_api')
  expect(request!.headers.get('authorization')).toBe('Bearer scoped-actor')
})
