import { beforeEach, describe, expect, test, vi } from 'vitest'

const { fetch, relay, credential, held } = vi.hoisted(() => ({
  fetch: vi.fn<(_url: string, _init?: RequestInit) => Promise<Response>>(),
  relay: vi.fn<(_session: string, _route: string, _models: string[]) => string | undefined>(),
  credential: vi.fn<() => Promise<string>>(),
  held: vi.fn<() => unknown>(),
}))

vi.mock('@gugu/core/shared/egress', () => ({ egress: { fetch } }))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model', () => ({
  credentialForRuntimeRequest: credential, platformToolRelayForSession: relay, heldPlatformModelForSession: held,
}))

import { platformImageGenerationForSession } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-image'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])
const signal = () => new AbortController().signal
const tool = () => platformImageGenerationForSession('session-id')
const granting = (models: string[]) => held.mockReturnValue({ modelCapability: { platformCallableRoutes: { '/v1/images/generations': models } } })

beforeEach(() => {
  vi.resetAllMocks()
  credential.mockResolvedValue('fixture-token')
})

describe('platform image generation', () => {
  test('asks the granted route for the model the ticket names there, and returns the picture\'s bytes and real type', async () => {
    granting(['gpt-image-2'])
    relay.mockReturnValue('https://staging.example.test/')
    fetch.mockResolvedValue(Response.json({ data: [{ b64_json: Buffer.from(PNG).toString('base64') }] }))

    expect(tool().available()).toBe(true)
    const picture = await tool().run({ prompt: 'a red fox', size: '1024x1024' }, signal())
    const [url, request] = fetch.mock.calls[0]!
    expect(url).toBe('https://staging.example.test/v1/images/generations')
    // No egress header deadline: the upstream takes about a minute; the tool's own 180 s signal bounds it.
    expect(request).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer fixture-token' }, redirect: 'error', timeoutMs: 0 })
    expect(JSON.parse(String(request!.body))).toEqual({ model: 'gpt-image-2', prompt: 'a red fox', size: '1024x1024', n: 1, response_format: 'b64_json' })
    expect(relay).toHaveBeenLastCalledWith('session-id', '/v1/images/generations', ['gpt-image-2'])
    expect(picture).toEqual({ bytes: PNG, contentType: 'image/png' })
  })

  test('an upstream that answers with a link: the picture is fetched from it', async () => {
    granting(['MiniMax-H3-Image'])
    relay.mockReturnValue('https://staging.example.test')
    fetch.mockResolvedValueOnce(Response.json({ data: [{ url: 'https://cdn.example.test/p.jpg' }] }))
    fetch.mockResolvedValueOnce(new Response(JPEG))
    const picture = await tool().run({ prompt: 'p', size: '1536x1024' }, signal())
    expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body)).model).toBe('MiniMax-H3-Image')
    expect(fetch.mock.calls[1]![0]).toBe('https://cdn.example.test/p.jpg')
    expect(picture.contentType).toBe('image/jpeg')
  })

  test('no image route on the ticket: unavailable, refused before any credential or request', async () => {
    held.mockReturnValue({ modelCapability: { platformCallableRoutes: {} } })
    expect(tool().available()).toBe(false)
    await expect(tool().run({ prompt: 'p', size: '1024x1024' }, signal())).rejects.toThrow('does not grant image generation')
    expect(credential).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  test('a refusal says what happened without the provider\'s text; an answer that is no picture is not saved', async () => {
    granting(['gpt-image-2'])
    relay.mockReturnValue('https://staging.example.test')
    fetch.mockResolvedValueOnce(new Response('private provider detail', { status: 400 }))
    await expect(tool().run({ prompt: 'p', size: '1024x1024' }, signal())).rejects.toThrow(/^The image service refused the request \(HTTP 400\)\. This was not charged\./)
    fetch.mockResolvedValueOnce(Response.json({ data: [{ b64_json: Buffer.from('not a picture').toString('base64') }] }))
    await expect(tool().run({ prompt: 'p', size: '1024x1024' }, signal())).rejects.toThrow('not a picture')
    fetch.mockResolvedValueOnce(Response.json({ data: [] }))
    await expect(tool().run({ prompt: 'p', size: '1024x1024' }, signal())).rejects.toThrow('without a picture')
  })
})
