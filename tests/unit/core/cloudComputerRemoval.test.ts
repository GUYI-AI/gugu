import { describe, expect, it, vi } from 'vitest'
import { createCloudComputerClient, type CloudComputerDeleteTarget } from '../../../packages/core/src/cloud/cloudComputer'

const target = { machineId: 'a'.repeat(32), generation: 'generation-1' }
const baseUrl = 'https://example.invalid/control'
const accessToken = async () => 'fixture'

describe('cloud computer deletion', () => {
  it('uses only the confirmed identifiers and never retargets a deletion after a conflict', async () => {
    const replacement = { ...target, generation: 'generation-2' }
    const requests: Request[] = []
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      const request = new Request(url, init)
      requests.push(request)
      if (request.method === 'DELETE') return Response.json({ error: 'target_changed', message: 'changed' }, { status: 409 })
      return Response.json({ state: 'awake', deviceId: 'same-device', ...(requests.length === 1 ? target : replacement) })
    })
    let displayed: CloudComputerDeleteTarget | undefined
    const client = createCloudComputerClient({ baseUrl, accessToken, fetch, rereadState: async () => {
      const snapshot = await client.state()
      displayed = snapshot.deleteTarget
      return snapshot
    } })
    const confirmed = (await client.state()).deleteTarget!
    expect(confirmed).toEqual(target)
    const input = { ...confirmed, name: 'same name', owner: 'ignored' }
    await expect(client.remove(input)).rejects.toMatchObject({ status: 409, code: 'target_changed' })
    expect(requests.map(r => [r.method, r.url])).toEqual([
      ['GET', baseUrl + '/state'], ['DELETE', baseUrl + '/'], ['GET', baseUrl + '/state'],
    ])
    expect(await requests[1]!.json()).toEqual(target)
    expect(displayed).toEqual(replacement)
  })

  it('gives only removal the Edge deadline and confirms a lost response with one fresh read', async () => {
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
    const methods: string[] = []
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      methods.push(init!.method!)
      if (init!.method === 'DELETE') {
        deadline.abort(new DOMException('Timed out', 'TimeoutError'))
        throw init!.signal!.reason
      }
      return Response.json({ state: 'none' })
    })
    try {
      const client = createCloudComputerClient({ baseUrl, accessToken, fetch })
      await expect(client.remove(target)).resolves.toBeUndefined()
      expect(methods).toEqual(['DELETE', 'GET'])
      expect(timeout.mock.calls).toEqual([[60_000], [20_000]])
    } finally { timeout.mockRestore() }
  })

  it.each([502, 504])('rereads the displayed machine after HTTP %i without deleting again', async status => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ error: 'unavailable' }, { status }))
    const rereadState = vi.fn(async () => ({ state: 'asleep' as const, deviceId: 'd', error: null, since: null, deleteTarget: target }))
    const client = createCloudComputerClient({ baseUrl, accessToken, fetch, rereadState })
    await expect(client.remove(target)).rejects.toMatchObject({ code: 'delete_unconfirmed' })
    expect(rereadState).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('rereads a specifically unconfirmed provider pause without replaying DELETE', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => init!.method === 'DELETE'
      ? Response.json({ error: 'delete_unconfirmed' }, { status: 503 })
      : Response.json({ state: 'waking', ...target }))
    const client = createCloudComputerClient({ baseUrl, accessToken, fetch })
    await expect(client.remove(target)).rejects.toMatchObject({ status: 503, code: 'delete_unconfirmed' })
    expect(fetch.mock.calls.map(([, init]) => init!.method)).toEqual(['DELETE', 'GET'])
  })

  it.each([500, 503])('leaves an unrelated HTTP %i error intact without a state read', async status => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ error: 'internal' }, { status }))
    const client = createCloudComputerClient({ baseUrl, accessToken, fetch })
    await expect(client.remove(target)).rejects.toMatchObject({ status, code: 'internal' })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('does not infer deletion if the fresh read also fails', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => { throw Error('connection lost') })
    const client = createCloudComputerClient({ baseUrl, accessToken, fetch })
    await expect(client.remove(target)).rejects.toMatchObject({ code: 'delete_unconfirmed' })
    expect(fetch.mock.calls.map(([, init]) => init!.method)).toEqual(['DELETE', 'GET'])
  })

  it('never sends an unconfirmed or partial target, including from a cached older snapshot', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ state: 'awake', deviceId: 'd', machineId: target.machineId }))
    const client = createCloudComputerClient({ baseUrl, accessToken, fetch })
    expect((await client.state()).deleteTarget).toBeUndefined()
    for (const missing of [undefined, {}, { ...target, generation: '' }, { ...target, machineId: ' ' }]) {
      await expect(client.remove(missing as CloudComputerDeleteTarget)).rejects.toMatchObject({ code: 'bad_request' })
    }
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not retry or refresh on an unrelated busy response', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ error: 'busy' }, { status: 409 }))
    const rereadState = vi.fn(async () => null)
    const client = createCloudComputerClient({ baseUrl, accessToken, fetch, rereadState })
    await expect(client.remove(target)).rejects.toMatchObject({ code: 'busy' })
    expect(rereadState).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
