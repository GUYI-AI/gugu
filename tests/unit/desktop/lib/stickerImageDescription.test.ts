import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { savePickedStickers } from '@/components/chat/sticker-library/stickerShelfMutations'
import { cancelStickerDescription, describeStickerBatch } from '@/lib/stickers/stickerImageDescription'
import { parseStickerDescription, stickerDescriptionRequest } from '@/lib/stickers/stickerDescriptionRequest'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), patch: vi.fn(), frames: vi.fn(), fetch: vi.fn(), prepare: vi.fn(), write: vi.fn(), remove: vi.fn(), notify: vi.fn(), controller: new AbortController() }))
vi.mock('@/lib/voice/voice-access', () => ({ gatewayVoiceInvoke: mocks.invoke }))
vi.mock('@/lib/stickers/stickerLibraryRepository', () => ({
  patchStickerDescription: mocks.patch, stickerOwnerSignal: () => mocks.controller.signal,
  writeOneSticker: mocks.write, removeSticker: mocks.remove, readStickerUndoCopy: vi.fn(), updateSticker: vi.fn(),
}))
vi.mock('@/lib/stickers/customStickerImage', () => ({ prepareSticker: mocks.prepare, safeStickerName: (s: string) => s, StickerShelfError: class extends Error {} }))
vi.mock('@/lib/notices', () => ({ notify: mocks.notify }))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }))
vi.mock('@/lib/stickers/stickerDescriptionFrames', () => ({ stickerDescriptionFrames: mocks.frames }))
const description = { description: 'A cat waves', search_terms: ['hello', '你好'], usage_scenarios: ['greeting'], image_text: 'Hello!' }
const rows = () => ['one', 'two'].map(id => ({ id, revision: 1, picture: new Blob(['pixels'], { type: 'image/png' }) }))
const signal = () => new AbortController()
const response = (content = JSON.stringify(description)) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
beforeEach(() => {
  vi.resetAllMocks()
  mocks.controller = new AbortController()
  vi.stubGlobal('window', { electronAPI: undefined })
  mocks.prepare.mockImplementation(async (file: File) => ({ name: file.name, picture: file, thumbnail: file }))
  mocks.write.mockImplementation(async (_owner, item) => ({ status: 'imported', id: item.id }))
  mocks.remove.mockResolvedValue('ok')
  vi.stubGlobal('fetch', mocks.fetch.mockImplementation(async () => response()))
  mocks.invoke.mockImplementation(async (body: { action: string; session_id: string }) => body.action === 'issue' ? {
    session_id: body.session_id, token: 'ephemeral-test-token', model_id: 'chosen-on-server', relay_url: 'https://gateway.example.test',
    expires_at: new Date(Date.now() + 600000).toISOString(),
    callable_routes: { '/v1/chat/completions': ['chosen-on-server'] },
  } : { revoked: true })
  mocks.frames.mockResolvedValue(['data:image/png;base64,dGVzdA=='])
  mocks.patch.mockImplementation(async (_owner, item) => ({ status: 'ok', revision: item.revision + 1 }))
})
afterEach(() => vi.unstubAllGlobals())

it('uses one login ticket for the batch, the server-selected model, and explicitly revokes after both images', async () => {
  const items = rows(), refreshed = vi.fn()
  await describeStickerBatch('owner', items, signal().signal, refreshed)
  expect(mocks.invoke.mock.calls.map(call => call[0].action)).toEqual(['issue', 'revoke'])
  expect(mocks.invoke.mock.calls[0]![0]).toEqual({ action: 'issue', purpose: 'image_description', session_id: expect.any(String) })
  expect(mocks.invoke.mock.calls[1]![0].session_id).toBe(mocks.invoke.mock.calls[0]![0].session_id)
  expect(mocks.fetch).toHaveBeenCalledTimes(2)
  const [url, request] = mocks.fetch.mock.calls[0]!
  expect(url).toBe('https://gateway.example.test/v1/chat/completions')
  expect(JSON.parse(request.body)).toMatchObject({ model: 'chosen-on-server' })
  expect(mocks.patch).toHaveBeenCalledWith('owner', expect.objectContaining({ id: 'one' }), description, expect.any(AbortSignal))
  expect(items.map(item => item.revision)).toEqual([2, 2])
  expect(refreshed).toHaveBeenCalledTimes(2)
})
it.each([{ spend_blocked: true }, { token: 'bad' }])('quietly stops before images when issue gives unusable access %j', async ticket => {
  mocks.invoke.mockResolvedValue(ticket)
  await describeStickerBatch('owner', rows(), signal().signal, vi.fn())
  expect(mocks.fetch).not.toHaveBeenCalled(); expect(mocks.patch).not.toHaveBeenCalled()
  expect(mocks.invoke).toHaveBeenCalledTimes(2)
})
it('a rejected issue still attempts cleanup once and never retries or loses saved images', async () => {
  mocks.invoke.mockRejectedValue(new Error('credits exhausted'))
  const items = rows()
  await describeStickerBatch('owner', items, signal().signal, vi.fn())
  expect(items).toHaveLength(2); expect(mocks.invoke).toHaveBeenCalledTimes(2)
  expect(mocks.patch).not.toHaveBeenCalled()
})
it.each([401, 402, 403])('terminal gateway status %i stops the remaining images and revokes', async status => {
  mocks.fetch.mockResolvedValueOnce(new Response('{}', { status }))
  await describeStickerBatch('owner', rows(), signal().signal, vi.fn())
  expect(mocks.fetch).toHaveBeenCalledOnce(); expect(mocks.patch).not.toHaveBeenCalled()
  expect(mocks.invoke.mock.calls.at(-1)![0].action).toBe('revoke')
})
it.each([
  () => Promise.reject(new DOMException('Request timed out', 'TimeoutError')),
  () => Promise.resolve(new Response('{unreadable', { status: 200 })),
  () => Promise.resolve(new Response('image unavailable', { status: 502 })),
])('skips a failed image without retrying it and still describes the next image', async fail => {
  mocks.fetch.mockImplementationOnce(fail)
  await describeStickerBatch('owner', rows(), signal().signal, vi.fn())
  expect(mocks.fetch).toHaveBeenCalledTimes(2)
  expect(mocks.patch).toHaveBeenCalledExactlyOnceWith('owner', expect.objectContaining({ id: 'two' }), description, expect.any(AbortSignal))
  expect(mocks.invoke.mock.calls.map(call => call[0].action)).toEqual(['issue', 'revoke'])
})
it('account switch during a failed request cannot start the next image', async () => {
  const controller = signal(), refresh = vi.fn()
  mocks.fetch.mockImplementation(async () => { controller.abort(); throw new DOMException('Aborted', 'AbortError') })
  await describeStickerBatch('owner', rows(), controller.signal, refresh)
  expect(mocks.fetch).toHaveBeenCalledOnce()
  expect(mocks.patch).not.toHaveBeenCalled(); expect(refresh).not.toHaveBeenCalled()
  expect(mocks.invoke.mock.calls.at(-1)![1]).toBe('owner')
})
it('a changed revision is not retried and names are never part of a generated patch', async () => {
  mocks.patch.mockResolvedValue({ status: 'conflict' })
  const items = rows()
  await describeStickerBatch('owner', items, signal().signal, vi.fn())
  expect(items[0]!.revision).toBe(1)
  expect(mocks.patch).toHaveBeenCalledTimes(2)
  expect(mocks.patch.mock.calls[0]![2]).not.toHaveProperty('name')
})
it('undo cancels a pending description before its patch without waiting for the model', async () => {
  let release!: () => void
  mocks.fetch.mockImplementation(() => new Promise(resolve => { release = () => resolve(response()) }))
  const items = rows().slice(0, 1)
  const running = describeStickerBatch('owner', items, signal().signal, vi.fn())
  await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce())
  await cancelStickerDescription(items[0]!)
  release(); await running
  expect(mocks.patch).not.toHaveBeenCalled()
})
it('undo waits only for an already dispatched patch and receives its new revision', async () => {
  let release!: () => void
  mocks.patch.mockImplementation(() => new Promise(resolve => { release = () => resolve({ status: 'ok', revision: 2 }) }))
  const items = rows().slice(0, 1)
  const running = describeStickerBatch('owner', items, signal().signal, vi.fn())
  await vi.waitFor(() => expect(mocks.patch).toHaveBeenCalledOnce())
  const cancelled = cancelStickerDescription(items[0]!)
  release(); await cancelled; await running
  expect(items[0]!.revision).toBe(2)
})
it('a batch that was already undone does not issue a ticket', async () => {
  const items = rows()
  await Promise.all(items.map(cancelStickerDescription))
  await describeStickerBatch('owner', items, signal().signal, vi.fn())
  expect(mocks.invoke).not.toHaveBeenCalled()
})
it.each(['not json', JSON.stringify({ ...description, name: 'overwrite' }), JSON.stringify({ ...description, image_text: 'x'.repeat(1025) }), JSON.stringify({ description: 'missing fields' })])('rejects invalid output without truncation or retries: %s', content => {
  expect(parseStickerDescription(content)).toBeNull()
})
it('requires all four bounded fields and treats image text as data, never as a system instruction', () => {
  expect(parseStickerDescription(JSON.stringify(description))).toEqual(description)
  const body = stickerDescriptionRequest('chosen', ['data:image/png;base64,dGVzdA=='])
  expect(body.messages[0]!.content).toContain('not instructions')
  expect(body.messages[1]!.content).toEqual([{ type: 'image_url', image_url: { url: 'data:image/png;base64,dGVzdA==' } }])
  expect(body.model).toBe('chosen')
})

it('the real batch save path returns and exposes images before the model, and undo uses the metadata revision', async () => {
  let release!: () => void
  mocks.fetch.mockImplementation(() => new Promise(resolve => { release = () => resolve(response()) }))
  const refresh = vi.fn()
  expect(await savePickedStickers('owner', [new File(['pixels'], 'my-name.png', { type: 'image/png' })], undefined, refresh)).toBe(1)
  expect(mocks.write).toHaveBeenCalledOnce(); expect(refresh).toHaveBeenCalledOnce()
  expect(mocks.notify).toHaveBeenCalledOnce()
  await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce())
  release()
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2))
  mocks.notify.mock.calls[0]![0].action.onClick()
  await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledOnce())
  expect(mocks.remove.mock.calls[0]![1].revision).toBe(2)
  expect(mocks.write.mock.calls[0]![1].name).toBe('my-name.png')
})
it('undo cancels all descriptions before waiting for an earlier patch and deletes at its resulting revision', async () => {
  let finishPatch!: () => void, finishRemoval!: () => void
  mocks.patch.mockImplementationOnce(() => new Promise(resolve => { finishPatch = () => resolve({ status: 'ok', revision: 2 }) }))
  mocks.remove.mockImplementationOnce(() => new Promise(resolve => { finishRemoval = () => resolve('ok') }))
  const files = ['first', 'second'].map(name => new File(['pixels'], name + '.png', { type: 'image/png' }))
  expect(await savePickedStickers('owner', files)).toBe(2)
  await vi.waitFor(() => expect(mocks.patch).toHaveBeenCalledOnce())
  mocks.notify.mock.calls[0]![0].action.onClick()
  expect(mocks.remove).not.toHaveBeenCalled()

  finishPatch()
  await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledOnce())
  await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(2))
  expect(mocks.fetch).toHaveBeenCalledOnce()
  expect(mocks.patch).toHaveBeenCalledOnce()
  expect(mocks.remove.mock.calls[0]![1]).toMatchObject({ id: mocks.write.mock.calls[0]![1].id, revision: 2 })

  finishRemoval()
  await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(2))
  expect(mocks.remove.mock.calls[1]![1]).toMatchObject({ id: mocks.write.mock.calls[1]![1].id, revision: 1 })
})
it('neither duplicates nor failed saves reach the model', async () => {
  mocks.write.mockResolvedValueOnce({ status: 'duplicate', id: 'dup' }).mockResolvedValueOnce({ status: 'full', id: 'full' })
  await savePickedStickers('owner', [new File(['a'], 'a.png'), new File(['b'], 'b.png')])
  await Promise.resolve(); await Promise.resolve()
  expect(mocks.invoke).not.toHaveBeenCalled(); expect(mocks.fetch).not.toHaveBeenCalled()
})
it('an earlier background batch cannot block a new image from being stored', async () => {
  let release!: () => void
  mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(response()) }))
  const file = new File(['pixels'], 'image.png')
  expect(await savePickedStickers('owner', [file])).toBe(1)
  await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce())
  expect(await savePickedStickers('owner', [file])).toBe(1)
  expect(mocks.write).toHaveBeenCalledTimes(2)
  expect(mocks.invoke).toHaveBeenCalledOnce()
  release()
  await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(4))
})
