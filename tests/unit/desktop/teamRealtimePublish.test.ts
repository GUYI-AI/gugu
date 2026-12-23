// @vitest-environment node
// @@@team-publish — a team session broadcasts through team_publish_realtime on the topic itself; a personal one sends on
// the socket as before. Callers keep the channel object they made.
import { beforeEach, describe, expect, it, vi } from 'vitest'
const offered = vi.hoisted(() => ({ teamOrg: true }))
vi.mock('@gugu/core/cloud/optionalServices', () => ({ capabilityOffered: async (name: string) => name === 'team_org' && offered.teamOrg }))
import { withTeamPublish } from '../../../apps/desktop/edition-team/wire/team-realtime'

type Wrapped = { channel: (topic: string) => { send: (message: unknown) => Promise<unknown>; on: () => unknown } }
const wrap = (client: unknown, accessToken: () => Promise<string>, fetcher: unknown) =>
  withTeamPublish(client as never, accessToken, fetcher as typeof fetch) as unknown as Wrapped

const token = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
const TEAM = token({ sub: 'u-1', app_metadata: { gugu_account_kind: 'team_member' } })
const PERSONAL = token({ sub: 'u-2' })

function rawClient() {
  const made: Array<{ topic: string; send: ReturnType<typeof vi.fn> }> = []
  const client = {
    channel(topic: string) {
      const socket = vi.fn(async () => 'ok')
      const channel = { topic, send: socket, on() { return channel }, subscribe() { return channel } }
      made.push({ topic, send: socket })
      return channel
    },
  }
  return { client, made }
}

describe('team publish adapter', () => {
  beforeEach(() => {
    offered.teamOrg = true
    process.env.GUGU_SUPABASE_URL = 'http://127.0.0.1:1'
    process.env.GUGU_SUPABASE_ANON_KEY = 'anon'
  })

  it('a personal account sends on the socket, unchanged', async () => {
    const { client, made } = rawClient()
    const fetcher = vi.fn()
    const wrapped = wrap(client, async () => PERSONAL, fetcher)
    const message = { type: 'broadcast', event: 'broadcast', payload: { a: 1 } }
    await expect(wrapped.channel('device-rpc:d-1').send(message)).resolves.toBe('ok')
    expect(made[0]!.send).toHaveBeenCalledWith(message)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('a team session publishes through the RPC on the topic itself, never on the socket; the channel stays itself', async () => {
    const { client, made } = rawClient()
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }))
    const wrapped = wrap(client, async () => TEAM, fetcher)
    const channel = wrapped.channel('device-rpc:d-1')
    expect(channel.on()).toBe(channel)
    await expect(channel.send({ type: 'broadcast', event: 'broadcast', payload: { a: 1 } })).resolves.toBe('ok')
    expect(made[0]!.send).not.toHaveBeenCalled()
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:1/rest/v1/rpc/team_publish_realtime')
    expect(new Headers(init.headers).get('content-profile')).toBe('cloud_team_api')
    expect(JSON.parse(String(init.body))).toEqual({ p_topic: 'device-rpc:d-1', p_payload: { a: 1 }, p_event: 'broadcast' })
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TEAM}`)
  })

  it('a refused publication fails loudly; an unknown account kind is refused before any request', async () => {
    const { client } = rawClient()
    const fetcher = vi.fn(async () => new Response('{"message":"no"}', { status: 403 }))
    const team = wrap(client, async () => TEAM, fetcher)
    await expect(team.channel('t').send({ type: 'broadcast', event: 'e', payload: null })).rejects.toThrow('refused')
    const unknown = wrap(rawClient().client, async () => token({ app_metadata: { gugu_account_kind: 'other' } }), fetcher)
    fetcher.mockClear()
    await expect(unknown.channel('t').send({ type: 'broadcast', event: 'e', payload: null })).rejects.toThrow('refused')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('an installation without team organization refuses a team publication before any request', async () => {
    offered.teamOrg = false
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }))
    const team = wrap(rawClient().client, async () => TEAM, fetcher)
    await expect(team.channel('t').send({ type: 'broadcast', event: 'e', payload: null })).rejects.toMatchObject({ code: 'team_unavailable' })
    expect(fetcher).not.toHaveBeenCalled()
  })
})
