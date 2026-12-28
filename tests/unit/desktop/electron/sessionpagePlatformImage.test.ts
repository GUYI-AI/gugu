import { beforeEach, describe, expect, test, vi } from 'vitest'

const { fetch, ticket, invoke } = vi.hoisted(() => ({
  fetch: vi.fn<(_url: string, _init?: RequestInit) => Promise<Response>>(),
  ticket: vi.fn<(_auth: unknown, _signal: AbortSignal) => Promise<unknown>>(),
  invoke: vi.fn<(_auth: unknown, _body: Record<string, unknown>, _signal: AbortSignal) => Promise<Record<string, unknown>>>(),
}))
const { declared, label } = vi.hoisted(() => ({
  declared: vi.fn<(_name: string) => Promise<boolean>>(),
  label: vi.fn<(picture: { bytes: Uint8Array; contentType: string }, _producer: string, _draw: unknown) => Promise<unknown>>(),
}))
vi.mock('@gugu/core/cloud/optionalServices', () => ({ capabilityOffered: declared }))
vi.mock('@gugu/core/cloud/config', () => ({ getSupabaseUrl: () => 'https://api.example.test' }))
vi.mock('../../../../apps/desktop/electron/sessionpage/ai-image-label', () => ({ labelAiImage: label }))

vi.mock('@gugu/core/shared/egress', () => ({ egress: { fetch } }))
vi.mock('../../../../apps/desktop/electron/model-access', () => ({ invokeMediaModelAccess: invoke }))
vi.mock('../../../../apps/desktop/electron/sessionpage/account-tools-ticket', () => ({
  accountToolsTicket: ticket, accountToolsAvailable: () => true,
}))

import { platformImageGeneration } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-image'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])
const signal = () => new AbortController().signal
const auth = async () => ({ userId: 'owner', accessToken: 'test-token' })
const draw = vi.fn<(_bytes: Uint8Array, _type: string) => Promise<Uint8Array>>()
const tool = () => platformImageGeneration(draw)
const RELAY = 'https://staging.example.test/'
/** The account tools ticket's routes: alphabetical, as the service writes them, so their first model is not the default. */
const granting = (routes: Record<string, string[]>, spendBlocked?: string) => ticket.mockResolvedValue({
  id: 'ticket-id', owner: 'owner', token: 'fixture-token', relayUrl: RELAY, callableRoutes: routes, search: null, spendBlocked,
})
const listing = (fields: Record<string, unknown> = {}) => invoke.mockResolvedValue({
  modality: 'image', default: 'MiniMax-H3-Image', max_price_cny: 1,
  models: [{ id: 'MiniMax-H3-Image', name: 'H3', tagline: '', price_cny: 0.16 }, { id: 'A-dear-image', name: 'Dear', tagline: '', price_cny: 3 },
    { id: 'B-unpriced-image', name: 'Unpriced', tagline: '', price_cny: null }],
  ...fields,
})
const picture = () => fetch.mockResolvedValue(Response.json({ data: [{ b64_json: Buffer.from(PNG).toString('base64') }] }))

beforeEach(() => {
  vi.resetAllMocks()
  declared.mockResolvedValue(false)
  draw.mockResolvedValue(new Uint8Array())
})

describe('platform image generation', () => {
  test('labels the picture only where the installation declares it, naming the server as its maker', async () => {
    granting({ '/v1/images/generations': ['MiniMax-H3-Image'] })
    listing()
    picture()
    await tool().run({ prompt: 'p', size: '1024x1024' }, auth, signal())
    expect(label).not.toHaveBeenCalled()
    expect(draw).not.toHaveBeenCalled()

    declared.mockImplementation(async name => name === 'ai_content_label')
    label.mockResolvedValue({ bytes: JPEG, contentType: 'image/png' })
    picture()
    const result = await tool().run({ prompt: 'p', size: '1024x1024' }, auth, signal())
    expect(label).toHaveBeenCalledWith({ bytes: PNG, contentType: 'image/png' }, 'api.example.test', draw)
    expect(result).toEqual({ bytes: JPEG, contentType: 'image/png', model: 'MiniMax-H3-Image', price_cny: 0.16 })
  })

  test('a picture that cannot be marked is not saved, and the failure says it may be charged', async () => {
    granting({ '/v1/images/generations': ['MiniMax-H3-Image'] })
    listing()
    picture()
    declared.mockResolvedValue(true)
    label.mockRejectedValue(new Error('No window of this computer is connected'))
    await expect(tool().run({ prompt: 'p', size: '1024x1024' }, auth, signal())).rejects.toThrow(
      'The picture was drawn but could not be marked as AI-generated, so it was not saved (No window of this computer is connected). This may still be charged. Try again.')
  })

  test('where the mark cannot be drawn, no picture is asked for and nothing is charged', async () => {
    granting({ '/v1/images/generations': ['MiniMax-H3-Image'] })
    listing()
    declared.mockResolvedValue(true)
    draw.mockRejectedValue(new Error('No window of this computer is connected'))
    await expect(tool().run({ prompt: 'p', size: '1024x1024' }, auth, signal())).rejects.toThrow(
      'No AI-generated mark can be drawn right now, so no picture was made (No window of this computer is connected).')
    expect(fetch).not.toHaveBeenCalled()

    // What it tries with is a picture the real drawing takes.
    const { nodeDrawAiMark } = await vi.importActual<typeof import('../../../../apps/desktop/electron/sessionpage/ai-image-label')>(
      '../../../../apps/desktop/electron/sessionpage/ai-image-label')
    const [bytes, type] = draw.mock.calls[0]!
    await expect(nodeDrawAiMark(bytes, type as 'image/png')).resolves.toBeInstanceOf(Uint8Array)
  })

  test('a server that cannot be asked about the label stops the call before anything is drawn or charged', async () => {
    granting({ '/v1/images/generations': ['MiniMax-H3-Image'] })
    listing()
    declared.mockRejectedValue(new Error('capabilities() failed with HTTP 503'))
    await expect(tool().run({ prompt: 'p', size: '1024x1024' }, auth, signal())).rejects.toThrow('HTTP 503')
    expect(fetch).not.toHaveBeenCalled()
  })

  test('draws with the service\'s default for this person, not the ticket\'s first model, and says the model and price', async () => {
    granting({ '/v1/images/generations': ['MiniMax-H3-Image', 'A-dear-image'].sort() })
    listing()
    picture()

    expect(tool().available()).toBe(true)
    const result = await tool().run({ prompt: 'a red fox', size: '1024x1024' }, auth, signal())
    expect(invoke.mock.calls[0]![1]).toEqual({ action: 'media_models', modality: 'image', size: '1024x1024', edit: false })
    const [url, request] = fetch.mock.calls[0]!
    expect(url).toBe('https://staging.example.test/v1/images/generations')
    // No egress header deadline: the upstream takes about a minute; the tool's own 180 s signal bounds it.
    expect(request).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer fixture-token' }, redirect: 'error', timeoutMs: 0 })
    expect(JSON.parse(String(request!.body))).toEqual({ model: 'MiniMax-H3-Image', prompt: 'a red fox', size: '1024x1024', n: 1, response_format: 'b64_json' })
    expect(result).toEqual({ bytes: PNG, contentType: 'image/png', model: 'MiniMax-H3-Image', price_cny: 0.16 })
  })

  test('an upstream that answers with a link: the picture is fetched from it', async () => {
    granting({ '/v1/images/generations': ['MiniMax-H3-Image'] })
    listing()
    fetch.mockResolvedValueOnce(Response.json({ data: [{ url: 'https://cdn.example.test/p.jpg' }] }))
    fetch.mockResolvedValueOnce(new Response(JPEG))
    const result = await tool().run({ prompt: 'p', size: '1536x1024' }, auth, signal())
    expect(fetch.mock.calls[1]![0]).toBe('https://cdn.example.test/p.jpg')
    expect(result.contentType).toBe('image/jpeg')
  })

  test('a model above the cap, unpriced under a cap, or not offered is refused before any credential or request', async () => {
    granting({ '/v1/images/generations': ['MiniMax-H3-Image', 'A-dear-image', 'B-unpriced-image', 'C-other'] })
    listing()
    await expect(tool().run({ prompt: 'p', size: '1024x1024', model: 'A-dear-image' }, auth, signal()))
      .rejects.toThrow(/^Image model A-dear-image is estimated at ¥3, above the per-call cap of ¥1\. This was not charged\. Call session_list_models/)
    await expect(tool().run({ prompt: 'p', size: '1024x1024', model: 'B-unpriced-image' }, auth, signal()))
      .rejects.toThrow('cannot be estimated, and calls here are capped at ¥1')
    await expect(tool().run({ prompt: 'p', size: '1024x1024', model: 'C-other' }, auth, signal()))
      .rejects.toThrow('choose one of: MiniMax-H3-Image, A-dear-image, B-unpriced-image')
    expect(fetch).not.toHaveBeenCalled()

    listing({ max_price_cny: null })
    picture()
    await expect(tool().run({ prompt: 'p', size: '1024x1024', model: 'A-dear-image' }, auth, signal()))
      .resolves.toMatchObject({ model: 'A-dear-image', price_cny: 3 })
  })

  test('a change is a form that carries its own size and formats, with the picture, on the edit route', async () => {
    granting({ '/v1/images/generations': ['MiniMax-H3-Image'], '/v1/images/edits': ['MiniMax-H3-Image'] })
    listing()
    picture()
    await tool().run({ prompt: 'make it blue', size: '1024x1536', image: { bytes: JPEG, contentType: 'image/jpeg' }, options: { quality: 'high' } },
      auth, signal())
    // The price asked for is this edit's: the gateway may price an edit, and its size, differently.
    expect(invoke.mock.calls[0]![1]).toEqual({ action: 'media_models', modality: 'image', size: '1024x1536', edit: true })
    const [url, request] = fetch.mock.calls[0]!
    expect(url).toBe('https://staging.example.test/v1/images/edits')
    expect(request!.headers).toEqual({ Authorization: 'Bearer fixture-token' })
    const form = request!.body as FormData
    // The gateway's channel overrides do not reach a multipart body: without these the upstream answers at its own size, as a link.
    expect(Object.fromEntries([...form.entries()].filter(([key]) => key !== 'image'))).toEqual({
      quality: 'high', model: 'MiniMax-H3-Image', prompt: 'make it blue', size: '1024x1536', n: '1', response_format: 'b64_json', output_format: 'png',
    })
    const image = form.get('image') as File
    expect(image.type).toBe('image/jpeg')
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(JPEG)
  })

  test('a model the ticket does not grant for changing pictures is refused before the request', async () => {
    granting({ '/v1/images/generations': ['MiniMax-H3-Image'] })
    listing()
    await expect(tool().run({ prompt: 'p', size: '1024x1024', image: { bytes: PNG, contentType: 'image/png' } }, auth, signal()))
      .rejects.toThrow('This account cannot change pictures with MiniMax-H3-Image. This was not charged. Leave image_path out')
    expect(fetch).not.toHaveBeenCalled()
  })

  test('no image route on the ticket: listed, but refused before any request, naming the model', async () => {
    granting({})
    listing()
    expect(tool().available()).toBe(true)
    await expect(tool().run({ prompt: 'p', size: '1024x1024' }, auth, signal())).rejects.toThrow('This account cannot draw pictures with MiniMax-H3-Image')
    expect(fetch).not.toHaveBeenCalled()
  })

  test('an account with no credit to spend hears the gateway\'s sentence before anything is sent (gugu-dev#2368)', async () => {
    granting({ '/v1/images/generations': ['MiniMax-H3-Image'], '/v1/images/edits': ['MiniMax-H3-Image'] },
      '咕咕积分不足。充值或开通会员后再发一次，或等下个周期额度刷新。')
    await expect(tool().run({ prompt: 'p', size: '1024x1024', image: { bytes: PNG, contentType: 'image/png' } }, auth, signal())).rejects.toThrow(/^咕咕积分不足。充值或开通会员后再发一次，或等下个周期额度刷新。$/)
    expect(invoke).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  test('a refusal in the gateway\'s words is said in those words (gugu-dev#2368)', async () => {
    granting({ '/v1/images/generations': ['MiniMax-H3-Image'] })
    listing()
    fetch.mockResolvedValueOnce(Response.json({ error: { message: '咕咕积分不足。充值或开通会员后再发一次，或等下个周期额度刷新。', code: 'credits_exhausted' } }, { status: 400 }))
    await expect(tool().run({ prompt: 'p', size: '1024x1024' }, auth, signal())).rejects.toThrow(/^咕咕积分不足。充值或开通会员后再发一次，或等下个周期额度刷新。$/)
  })

  test('a refusal says what happened without the provider\'s text; an answer that is no picture is not saved', async () => {
    granting({ '/v1/images/generations': ['MiniMax-H3-Image'] })
    listing()
    fetch.mockResolvedValueOnce(new Response('private provider detail', { status: 400 }))
    await expect(tool().run({ prompt: 'p', size: '1024x1024' }, auth, signal())).rejects.toThrow(/^The image service refused the request \(HTTP 400\)\. This was not charged\./)
    fetch.mockResolvedValueOnce(Response.json({ data: [{ b64_json: Buffer.from('not a picture').toString('base64') }] }))
    await expect(tool().run({ prompt: 'p', size: '1024x1024' }, auth, signal())).rejects.toThrow('not a picture')
    fetch.mockResolvedValueOnce(Response.json({ data: [] }))
    await expect(tool().run({ prompt: 'p', size: '1024x1024' }, auth, signal())).rejects.toThrow('without a picture')
  })
})
