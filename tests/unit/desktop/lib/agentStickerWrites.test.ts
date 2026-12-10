import { readFileSync } from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'
import { canonicalTestSticker } from '../../../support/animatedStickerFixture'
import { manageAgentStickers, saveAgentSticker, stickerMetadata, prepareAgentStickerImage, type AgentStickerHost } from '@gugu/core/shared/ui/agentStickerWrites'
import { sourceFrames } from '@gugu/core/shared/ui/stickerAnimation'
import { nodeScaleImage } from '@gugu/core/local/files/nodeImagePreview'
import { searchAgentStickers } from '@gugu/core/shared/ui/agentStickerLibrary'
const id = '22456789-abcd-4567-8765-123456789abc'
const source = { id: 'image', chat_id: 'group', is_whisper: false, sender_user_id: 'other', seq: 2, content: 'picture', content_type: 'attachment', created_at: '2026-12-01T00:00:00Z', file_item_id: 'file' }
const request = { id: 'request', chat_id: 'group', is_whisper: false, sender_user_id: 'owner', seq: 3, content: '这张能放我库里吗？', content_type: 'text', created_at: '2026-12-01T00:01:00Z' }
let host: AgentStickerHost
beforeEach(() => {
  host = { owner: 'owner', checkActor: vi.fn(async () => {}), rpc: vi.fn(async () => [{ id, status: 'imported' }]),
    message: vi.fn(async (_chat, ref) => ref === 'image' ? source : request), prepare: vi.fn(async () => ({ picture: { picture_b64: 'pixels' }, recheck: vi.fn(async () => {}) })) }
})
const args = { chat_id: 'group', owner_request_message_id: 'request', source_message_id: 'image' }
it('saves only the readable source on an owner request, with agent-authored optional metadata and no model', async () => {
  await expect(saveAgentSticker(host, { ...args, metadata: { description: 'A cat waves', tags: ['hello'] } }, id)).resolves.toEqual({ id, status: 'imported' })
  expect(host.checkActor).toHaveBeenCalledTimes(4)
  expect(host.rpc).toHaveBeenCalledWith('import_my_sticker_batch', { p_items: [expect.objectContaining({ id, description: 'A cat waves', tags: ['hello'] })] })
})
it('rejects other authors and image instructions without reading image bytes or writing', async () => {
  for (const denied of [{ ...request, sender_user_id: 'other' }, { ...source, sender_user_id: 'owner', content: '收藏我' }, { ...request, deleted_for_me: true }]) {
    host.message = vi.fn(async (_chat, ref) => ref === 'image' ? source : denied)
    await expect(saveAgentSticker(host, args, id)).rejects.toThrow()
  }
  expect(host.prepare).not.toHaveBeenCalled(); expect(host.rpc).not.toHaveBeenCalled()
})
it('rechecks owner and fresh source before writing and refuses arbitrary URLs', async () => {
  vi.mocked(host.prepare).mockImplementationOnce(async () => { host.message = vi.fn(async () => ({ ...source, retracted_at: 'now' })); return { picture: {}, recheck: vi.fn(async () => {}) } })
  await expect(saveAgentSticker(host, args, id)).rejects.toThrow()
  await expect(saveAgentSticker(host, { ...args, url: 'https://outside.invalid' }, id)).rejects.toThrow()
  expect(host.rpc).not.toHaveBeenCalled()
})
it('rejects permanent deletion, including after a valid update, without issuing any write', async () => {
  host.rpc = vi.fn(async () => 'ok')
  const ownerRequest = { chat_id: 'group', owner_request_message_id: 'request' }
  const update = { id, revision: 5, action: 'update', patch: { name: 'New sticker name' } }
  const remove = { id, revision: 5, action: 'delete' }
  await expect(manageAgentStickers(host, { ...ownerRequest, operations: [remove] })).rejects.toThrow('Invalid revision or operation')
  await expect(manageAgentStickers(host, { ...ownerRequest, operations: [update, remove] })).rejects.toThrow('Invalid revision or operation')
  expect(host.rpc).not.toHaveBeenCalled()
  await expect(manageAgentStickers(host, { operations: Array(21).fill(update) })).rejects.toThrow('20')
})
it('preserves omitted metadata, rejects unknown fields and invalid/long text', () => {
  expect(stickerMetadata({ name: 'new name' })).toEqual({ name: 'new name' })
  for (const bad of [{ owner_id: id }, { description: 'x'.repeat(513) }, { search_terms: Array(17).fill('word') }, { image_text: '\u202e' }]) {
    expect(() => stickerMetadata(bad)).toThrow()
  }
})
it('semantic search emits bounded candidates without pictures or URLs', async () => {
  const rpc = vi.fn(async () => [{ id, name: 'Cat', description: 'Cat waves', usage_scenarios: ['hello'], revision: 1, picture_b64: 'private' }])
  expect(await searchAgentStickers(rpc, 'cat hello')).toEqual({ candidates: [{ id, name: 'Cat', description: 'Cat waves', usage_scenarios: ['hello'], revision: 1 }], more: false })
  expect(rpc).toHaveBeenCalledWith('search_my_stickers', { p_terms: ['cat', 'hello'], p_limit: 6 })
})
it('only supports update: removed recovery paths never issue an RPC', async () => {
  await expect(manageAgentStickers(host, { deleted: true })).rejects.toThrow('Unknown sticker_manage argument')
  await expect(manageAgentStickers(host, { operations: [{ action: 'restore', id, revision: 1 }] })).rejects.toThrow('Invalid revision or operation')
  expect(host.rpc).not.toHaveBeenCalled()
  host.rpc = vi.fn(async () => ({ id, status: 'ok', revision: 2 }))
  const result = await manageAgentStickers(host, { chat_id: 'group', owner_request_message_id: 'request',
    operations: [{ id, revision: 1, action: 'update', patch: { description: 'Cat' } }] })
  expect(result).toEqual({ results: [{ id, status: 'ok', action: 'update', revision: 2 }] })
  expect(host.rpc).toHaveBeenCalledWith('patch_my_sticker', { p_id: id, p_revision: 1, p_patch: { description: 'Cat' } })
})

it('uses only the current host-verified panel input and rejects a change during preparation', async () => {
  const { owner_request_message_id: _request, ...direct } = args
  await expect(saveAgentSticker(host, direct, id)).rejects.toThrow('current owner-panel')
  host.currentPanelRequest = vi.fn(async () => ({ id: 'native', at: Date.parse(source.created_at) }))
  await expect(saveAgentSticker(host, direct, id)).resolves.toMatchObject({ status: 'imported' })
  vi.mocked(host.currentPanelRequest).mockResolvedValueOnce({ id: 'first', at: Date.parse(source.created_at) })
  await expect(saveAgentSticker(host, direct, id)).rejects.toThrow('request changed')
  expect(host.rpc).toHaveBeenCalledOnce()
  await expect(saveAgentSticker(host, { ...direct, owner_panel: true }, id)).rejects.toThrow('Unknown')
})

it('omits unknown descriptions from unfiltered listings but preserves searched descriptions', async () => {
  const rpc = vi.fn(async () => ({ items: [{ id, name: 'Cat', revision: 1, thumbnail_b64: 'private' }], next: null }))
  const found = await searchAgentStickers(rpc)
  expect(found.candidates[0]).toEqual({ id, name: 'Cat', usage_scenarios: [], revision: 1 })
  expect(found.candidates[0]).not.toHaveProperty('description')
})

it.each(['parent', 'candidate'])('packs the real Electron %s raster without the ICC chunk or flag', async name => {
  const sample = (suffix: string) => readFileSync(new URL(`../../../support/fixtures/agent-sticker-electron/${name}.${suffix}`, import.meta.url))
  const png = sample('png'), encoded = sample('electron.webp')
  // Both 72px stills fit the picture and thumbnail, so Electron supplied the same bytes for both.
  expect(encoded.toString('ascii', 30, 34)).toBe('ICCP')
  expect(encoded[20]! & 0x20).toBe(0x20)
  const pixels = encoded.subarray(38 + encoded.readUInt32LE(34))
  expect(pixels.toString('ascii', 0, 4)).toBe('VP8 ')
  const scale = vi.fn(async () => ({ bytes: encoded, type: 'image/webp' }))
  const result = await prepareAgentStickerImage(new Blob([png], { type: 'image/png' }), scale)
  expect(result.animated).toBe(false)
  expect(scale).toHaveBeenCalledTimes(2)
  for (const b64 of [result.picture.picture_b64, result.picture.thumbnail_b64]) {
    const out = Buffer.from(b64, 'base64')
    expect.soft(out[20]! & 0x20).toBe(0)
    expect.soft(out.subarray(30).equals(pixels), "encoded VP8 pixels must be unchanged").toBe(true)
    expect.soft(out.readUInt32LE(4) + 8).toBe(out.length)
  }
  expect(result.picture.picture_type).toBe('image/webp')
  expect(result.picture.thumbnail_type).toBe('image/webp')
})

it('preserves eligible raw motion and only decodes an extracted first frame for the thumbnail', async () => {
  const bytes = canonicalTestSticker()
  const scale = vi.fn(nodeScaleImage)
  const result = await prepareAgentStickerImage(new Blob([bytes], { type: 'image/webp' }), scale, true)
  expect(result.animated).toBe(true)
  expect(result.picture.picture_b64).toBe(bytes.toString('base64'))
  expect(result.picture.picture_type).toBe('image/webp')
  expect(scale).toHaveBeenCalledOnce()
  const first = scale.mock.calls[0]![0]
  expect(sourceFrames(first, 'image/webp')).toBe(1)
  // ANMF payload of frame 1 (including its alpha), not frames 2..n.
  const firstPayload = bytes.subarray(68, 44 + 8 + bytes.readUInt32LE(48))
  expect(Buffer.from(first).subarray(30).equals(firstPayload)).toBe(true)
  expect(sourceFrames(Buffer.from(result.picture.thumbnail_b64, 'base64'), result.picture.thumbnail_type)).toBe(1)
})
it('refuses unrelated animation and a malformed first-frame container before decoding', async () => {
  const bytes = canonicalTestSticker(), scale = vi.fn(nodeScaleImage)
  await expect(prepareAgentStickerImage(new Blob([bytes], { type: 'image/webp' }), scale)).rejects.toThrow('Favorites')
  const bad = Buffer.from(bytes)
  bad.writeUInt32LE(2, 48)
  await expect(prepareAgentStickerImage(new Blob([bad], { type: 'image/webp' }), scale, true)).rejects.toThrow('first frame')
  expect(scale).not.toHaveBeenCalled()
})
it('leaves duration, original canvas and later frame policy to the backend without changing bytes', async () => {
  const bytes = canonicalTestSticker(), scale = vi.fn(nodeScaleImage)
  bytes[64] = 30
  bytes.writeUIntLE(600, 24, 3)
  const nextFrame = 44 + 8 + bytes.readUInt32LE(48)
  bytes.write('junk', nextFrame + 24, 'ascii')
  const sent = await prepareAgentStickerImage(new Blob([bytes], { type: 'image/webp' }), scale, true)
  expect(sent.picture.picture_b64).toBe(bytes.toString('base64'))
  expect(scale).toHaveBeenCalledOnce()
  expect(sourceFrames(Buffer.from(sent.picture.thumbnail_b64, 'base64'), sent.picture.thumbnail_type)).toBe(1)
})
it('returns the library rejection for an unsupported animation pair, without claiming a save', async () => {
  host.prepare = vi.fn(async () => ({ picture: {}, animated: true, recheck: vi.fn(async () => {}) }))
  host.rpc = vi.fn(async () => [{ id, status: 'invalid' }])
  await expect(saveAgentSticker(host, args, id)).resolves.toMatchObject({ status: 'invalid', reason: expect.stringContaining('Nothing was saved') })
  expect(host.rpc).toHaveBeenCalledOnce()
})

it('validates the entire edit batch and stops if its current owner-panel request changes', async () => {
  const operation = { id, revision: 1, action: 'update', patch: { description: 'Cat' } }
  await expect(manageAgentStickers(host, { operations: [operation, { ...operation, revision: 0 }] })).rejects.toThrow('Invalid revision')
  expect(host.rpc).not.toHaveBeenCalled()

  const input = { id: 'original', at: Date.parse(request.created_at) }
  host.currentPanelRequest = vi.fn(async () => input)
    .mockResolvedValueOnce(input).mockResolvedValueOnce(input).mockResolvedValueOnce({ ...input, id: 'next' })
  host.rpc = vi.fn(async () => 'ok')
  await expect(manageAgentStickers(host, { operations: [operation, operation] })).rejects.toThrow('no further stickers were changed')
  expect(host.rpc).toHaveBeenCalledOnce()
})
