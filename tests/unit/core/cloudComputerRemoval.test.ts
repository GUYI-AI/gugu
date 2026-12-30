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
    const client = createCloudComputerClient({ baseUrl, accessToken, fetch, onTargetChanged: async () => {
      displayed = (await client.state()).deleteTarget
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
    const onTargetChanged = vi.fn(async () => {})
    const client = createCloudComputerClient({ baseUrl, accessToken, fetch, onTargetChanged })
    await expect(client.remove(target)).rejects.toMatchObject({ code: 'busy' })
    expect(onTargetChanged).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
