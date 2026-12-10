import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { canonicalTestSticker } from '../../../support/animatedStickerFixture'
import type { Session } from '@supabase/supabase-js'
import { publishRendererSession } from '@/lib/sessionPublication'
import {
  listStickerPage, patchStickerDescription, readStickerUndoCopy, reconcileStickerImport, removeSticker, stageStickerFile, updateSticker, uploadStickerBatch,
} from '@/lib/stickers/stickerLibraryRepository'

const { call } = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ identityDb: {
  rpc: (name: string, args: Record<string, unknown>) => ({ abortSignal: (signal: AbortSignal) => call(name, args, signal) }),
} }))
vi.mock('@/lib/stickers/stickerWriteTransport', () => ({ stickerWriteDb: {
  rpc: (name: string, args: Record<string, unknown>) => ({ retry: () => ({ setHeader: () => ({ abortSignal: (signal: AbortSignal) => call(name, args, signal) }) }) }),
} }))
vi.mock('@/lib/files/imagePreview', () => ({
  imageSize: async () => ({ width: 1, height: 1 }),
  scaleBitmap: async () => ({ blob: file, width: 1, height: 1 }),
}))
const owner = (id: string | null) => publishRendererSession(id ? 'SIGNED_IN' : 'SIGNED_OUT', id ? { user: { id }, access_token: 'fixture-only' } as Session : null)
const id = '00113344-5566-4777-8888-9999aaaabbbb'
const added = '2026-01-02T03:04:05.000+00:00'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jcesAAAAASUVORK5CYII='
const label = { id, name: '猫', tags: ['想你'], added_at: added, favorite: true, collection_id: null, last_picked_at: null,
  revision: 3, thumbnail_b64: png, thumbnail_type: 'image/png' }
const file = new File([Buffer.from(png, 'base64')], 'cat.png', { type: 'image/png' })

const filter = { view: 'favorite', collectionId: null, query: '猫' } as const
const result = (data: unknown) => ({ data, error: null })

beforeEach(() => {
  owner('alice'); call.mockReset()
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }))
})
afterEach(() => { vi.unstubAllGlobals(); owner(null) })

it('lists only bounded thumbnails, with explicit criteria and an immutable keyset cursor', async () => {
  call.mockResolvedValueOnce(result({ items: [label], next: { before_at: added, before_id: id } }))
  const page = await listStickerPage('alice', filter, null)
  expect(page.next).toEqual({ beforeAt: added, beforeId: id })
  expect(page.items[0]).toMatchObject({ id, name: '猫', revision: 3, tags: ['想你'], favorite: true, collectionId: null })
  expect(page.items[0]).not.toHaveProperty('picture')
  expect(call).toHaveBeenCalledWith('list_my_sticker_page', { p_view: 'favorite', p_query: '猫', p_before_at: null, p_before_id: null, p_collection: null }, expect.any(AbortSignal))
  call.mockResolvedValueOnce(result({ items: [], next: null }))
  await listStickerPage('alice', filter, page.next)
  expect(call.mock.lastCall?.[1]).toMatchObject({ p_before_at: added, p_before_id: id })
})

it('does not accept a URL, arbitrary SVG, or large out-of-contract manifest', async () => {
  for (const items of [
    [{ ...label, thumbnail_b64: 'https://outside.invalid/image.png' }],
    [{ ...label, thumbnail_b64: btoa('<svg></svg>'), thumbnail_type: 'image/png' }],
    Array.from({ length: 25 }, () => label),
  ]) {
    call.mockResolvedValueOnce(result({ items, next: null }))
    await expect(listStickerPage('alice', filter, null)).rejects.toMatchObject({ code: 'invalidResponse' })
  }
})

it('stages only a fresh exact authorized read and refuses an ABA session change', async () => {
  call.mockResolvedValueOnce(result({ ...label, picture_b64: png, picture_type: 'image/png' }))
  const picked = await stageStickerFile('alice', id)
  expect(picked.name).toBe('猫.png')
  expect(Buffer.from(await picked.arrayBuffer()).toString('base64')).toBe(png)
  let resolve!: (data: unknown) => void
  call.mockImplementationOnce(() => new Promise(r => { resolve = r }))
  const pending = stageStickerFile('alice', id)
  owner('bob'); owner('alice')
  resolve(result({ ...label, picture_b64: png, picture_type: 'image/png' }))
  await expect(pending).rejects.toMatchObject({ code: 'revoked' })
  await expect(stageStickerFile('bob', id)).rejects.toMatchObject({ code: 'revoked' })
})

it('uses CAS for metadata and deletion and preserves missing/failure distinction', async () => {
  call.mockResolvedValueOnce(result('conflict')).mockResolvedValueOnce(result('missing'))
  const base = { id, revision: 3 }
  await expect(updateSticker('alice', base, { name: 'Renamed', tags: ['cat'], collectionId: null, favorite: true })).resolves.toBe('conflict')
  expect(call.mock.calls[0]![1]).toMatchObject({ p_id: id, p_revision: 3, p_name: 'Renamed', p_tags: ['cat'], p_favorite: true })
  await expect(removeSticker('alice', base)).resolves.toBe('missing')
  expect(call.mock.calls[1]![1]).toEqual({ p_id: id, p_revision: 3 })
})

it('reconciles only requested historical receipt IDs, including duplicate receipts after the image is deleted', async () => {
  const other = '00113344-5566-4777-8888-9999aaaabbbc'
  const receipt = { id, status: 'duplicate', existing_id: other }
  call.mockResolvedValueOnce({ data: null, error: { code: '', message: 'connection lost' } }).mockResolvedValueOnce(result([receipt]))
  await expect(uploadStickerBatch('alice', [{ id, name: 'Cat', tags: [], collectionId: null, picture: file, thumbnail: file }])).rejects.toMatchObject({ code: 'uncertain' })
  await expect(reconcileStickerImport('alice', [id, other])).resolves.toEqual([{ id, status: 'duplicate', existingId: other }])
  expect(call.mock.calls.map(x => x[0])).toEqual(['import_my_sticker_batch', 'check_my_sticker_imports'])
  call.mockResolvedValueOnce(result([receipt]))
  await expect(reconcileStickerImport('alice', [other])).rejects.toMatchObject({ code: 'invalidResponse' })
})


it('reads all four descriptions with the original animation and sends them unchanged on a fresh import', async () => {
  const original = canonicalTestSticker().toString('base64')
  const meta = { description: 'Cat 🌱', search_terms: ['cat', 'meow'], usage_scenarios: ['greetings'], image_text: 'Hi' }
  const fresh = '00113344-5566-4777-8888-9999aaaabbff'
  call.mockResolvedValueOnce(result({ id, name: label.name, added_at: added, picture_b64: original, picture_type: 'image/webp', ...meta }))
    .mockResolvedValueOnce(result([{ id: fresh, status: 'imported', existing_id: null }]))
  const snapshot = await readStickerUndoCopy('alice', id)
  expect(snapshot.metadata).toEqual(meta)
  await uploadStickerBatch('alice', [{ ...snapshot, id: fresh, name: label.name, tags: label.tags, collectionId: null, thumbnail: file }])
  expect(call.mock.calls[0]?.slice(0, 2)).toEqual(['read_my_sticker', { p_id: id }])
  expect(call.mock.calls[1]?.slice(0, 2)).toEqual(['import_my_sticker_batch', { p_items: [{
    id: fresh, name: label.name, tags: label.tags, collection_id: null, picture_b64: original, picture_type: 'image/webp',
    thumbnail_b64: png, thumbnail_type: 'image/png', ...meta,
  }] }])
})
const undoRead = { id, name: label.name, added_at: added, picture_b64: png, picture_type: 'image/png' }
const emptyMetadata = { description: '', search_terms: [], usage_scenarios: [], image_text: '' }

it('accepts explicit empty metadata and distinguishes a missing sticker row', async () => {
  call.mockResolvedValueOnce(result({ ...undoRead, ...emptyMetadata })).mockResolvedValueOnce(result(null))
  expect((await readStickerUndoCopy('alice', id)).metadata).toEqual(emptyMetadata)
  await expect(readStickerUndoCopy('alice', id)).rejects.toMatchObject({ code: 'gone' })
})

it.each(['all', 'description', 'search_terms', 'usage_scenarios', 'image_text'] as const)(
  'rejects metadata missing %s before a delete', async missing => {
    const wire: Record<string, unknown> = { ...undoRead, ...(missing === 'all' ? {} : emptyMetadata) }
    delete wire[missing]
    call.mockResolvedValueOnce(result(wire))
    await expect(readStickerUndoCopy('alice', id)).rejects.toMatchObject({ code: 'invalidResponse' })
    expect(call.mock.calls.map(x => x[0])).toEqual(['read_my_sticker'])
  },
)

it.each(Object.keys(emptyMetadata))('rejects null for non-nullable metadata field %s', async key => {
  call.mockResolvedValueOnce(result({ ...undoRead, ...emptyMetadata, [key]: null }))
  await expect(readStickerUndoCopy('alice', id)).rejects.toMatchObject({ code: 'invalidResponse' })
})


it('patches only generated description fields with the original revision and returns the exact accepted next revision', async () => {
  const metadata = { description: 'A cat', search_terms: ['cat'], usage_scenarios: ['hello'], image_text: '' }
  call.mockResolvedValueOnce(result({ id, status: 'ok', revision: 4 }))
  await expect(patchStickerDescription('alice', { id, revision: 3 }, metadata, new AbortController().signal))
    .resolves.toEqual({ status: 'ok', revision: 4 })
  expect(call).toHaveBeenCalledWith('patch_my_sticker', { p_id: id, p_revision: 3, p_patch: metadata }, expect.any(AbortSignal))
  expect(call.mock.calls[0]![1].p_patch).not.toHaveProperty('name')
})
it.each(['conflict', 'missing', 'invalid'])('does not retry a description patch rejected with %s', async status => {
  call.mockResolvedValueOnce(result({ id, status, revision: 8 }))
  await expect(patchStickerDescription('alice', { id, revision: 3 }, emptyMetadata, new AbortController().signal))
    .resolves.toEqual({ status: 'unchanged' })
  expect(call).toHaveBeenCalledOnce()
})
it.each([{ id: 'other', status: 'ok', revision: 4 }, { id, status: 'ok', revision: 8 }])('refuses an unbound generated-description receipt %j', async receipt => {
  call.mockResolvedValueOnce(result(receipt))
  await expect(patchStickerDescription('alice', { id, revision: 3 }, emptyMetadata, new AbortController().signal))
    .rejects.toMatchObject({ code: 'invalidResponse' })
})
