import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import { publishRendererSession } from '@/lib/sessionPublication'
import { prepareSticker } from '@/lib/stickers/customStickerImage'
import { cachedShelfStickers, importShelfSticker, listShelfStickers, readShelfSticker, removeShelfSticker } from '@/lib/stickers/customStickerShelf'

const { call } = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ identityDb: {
  rpc: (name: string, args: Record<string, unknown>) => ({ abortSignal: (signal: AbortSignal) => call(name, args, signal) }),
} }))
vi.mock('@/lib/stickers/customStickerImage', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/stickers/customStickerImage')>(), prepareSticker: vi.fn(),
}))
vi.mock('@/lib/files/imagePreview', () => ({ imageSize: async () => ({ width: 1, height: 1 }) }))
const id = '332d6722-980f-496b-9cbc-3f8d1bc82427'
const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jcesAAAAASUVORK5CYII=', 'base64')
const encoded = bytes.toString('base64')
const label = { id, name: 'cat', added_at: '2026-01-02T03:04:05Z', thumbnail_b64: encoded, thumbnail_type: 'image/png' }
const file = new File(['raw-private-bytes'], 'cat.jpg', { type: 'image/jpeg' })
const as = (id: string | null) => publishRendererSession(id ? 'SIGNED_IN' : 'SIGNED_OUT', id ? { user: { id } } as Session : null)

beforeEach(() => {
  as('alice')
  call.mockReset()
  vi.mocked(prepareSticker).mockReset().mockResolvedValue({
    name: 'cat', picture: new Blob([bytes], { type: 'image/png' }), thumbnail: new Blob([bytes], { type: 'image/png' }),
  })
})
afterEach(() => as(null))

it('reads the authenticated manifest, excludes full image bytes, and reads from the server again when reopened', async () => {
  call.mockResolvedValueOnce({ data: [label], error: null }).mockResolvedValueOnce({ data: [], error: null })
  const [item] = await listShelfStickers('alice')
  expect(Object.keys(item!).sort()).toEqual(['addedAt', 'id', 'name', 'thumbnail'])
  expect(item?.thumbnail.size).toBe(bytes.length)
  expect(cachedShelfStickers('alice')).toHaveLength(1)
  expect(cachedShelfStickers('bob')).toBeUndefined()
  expect(call).toHaveBeenCalledWith('list_my_stickers', {}, expect.any(AbortSignal))
  expect(await listShelfStickers('alice')).toEqual([]) // Deletion from another device is reflected.
})

it('writes only normalized raster data and resolves a new send attachment from an authenticated read', async () => {
  call.mockResolvedValueOnce({ data: null, error: null })
  await importShelfSticker('alice', file)
  expect(call).toHaveBeenLastCalledWith('save_my_sticker', {
    p_id: expect.stringMatching(/^[0-9a-f-]{36}$/), p_name: 'cat', p_picture_type: 'image/png', p_thumbnail_type: 'image/png',
    p_picture_b64: encoded, p_thumbnail_b64: encoded,
  }, expect.any(AbortSignal))
  call.mockResolvedValueOnce({ data: { ...label, picture_b64: encoded, picture_type: 'image/png' }, error: null })
  const attached = await readShelfSticker('alice', id)
  expect(attached.name).toBe('cat.png')
  expect(attached.type).toBe('image/png')
  expect(Buffer.from(await attached.arrayBuffer())).toEqual(bytes)
  expect(call).toHaveBeenLastCalledWith('read_my_sticker', { p_id: id }, expect.any(AbortSignal))
  call.mockResolvedValueOnce({ data: null, error: null })
  await removeShelfSticker('alice', id)
  expect(call).toHaveBeenLastCalledWith('delete_my_sticker', { p_id: id }, expect.any(AbortSignal))
})

it('refuses signed-out and wrong-account work and clears a previous person’s thumbnails on sign-out', async () => {
  call.mockResolvedValueOnce({ data: [label], error: null })
  await listShelfStickers('alice')
  await expect(removeShelfSticker('bob', id)).rejects.toMatchObject({ code: 'account' })
  as(null)
  expect(cachedShelfStickers('alice')).toBeUndefined()
  await expect(readShelfSticker('alice', id)).rejects.toMatchObject({ code: 'account' })
  as('bob')
  await expect(importShelfSticker('alice', file)).rejects.toMatchObject({ code: 'account' })
  expect(call).toHaveBeenCalledTimes(1)
})

it('does not stage an old request even if the same user signs back in and the request later succeeds', async () => {
  let resolve!: (data: unknown) => void
  call.mockImplementationOnce(() => new Promise(r => { resolve = r }))
  const loading = readShelfSticker('alice', id)
  as('bob'); as('alice')
  resolve({ data: { ...label, picture_b64: encoded, picture_type: 'image/png' }, error: null })
  await expect(loading).rejects.toMatchObject({ code: 'account' })
})

it('distinguishes a missing item and quota from failure; never accepts a URL or SVG as an image response', async () => {
  call.mockResolvedValueOnce({ data: null, error: null })
  await expect(readShelfSticker('alice', id)).rejects.toMatchObject({ code: 'missing' })
  call.mockResolvedValueOnce({ data: null, error: { code: '23514', message: 'sticker_shelf_full' } })
  await expect(importShelfSticker('alice', file)).rejects.toMatchObject({ code: 'full' })
  call.mockResolvedValueOnce({ data: [{ ...label, thumbnail_b64: 'https://invalid.local/pic.png' }], error: null })
  await expect(listShelfStickers('alice')).rejects.toMatchObject({ code: 'sync' })
  call.mockResolvedValueOnce({ data: [{ ...label, thumbnail_b64: btoa('<svg/>'), thumbnail_type: 'image/png' }], error: null })
  await expect(listShelfStickers('alice')).rejects.toMatchObject({ code: 'sync' })
  call.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'migration not deployed' } })
  await expect(listShelfStickers('alice')).rejects.toMatchObject({ code: 'sync' })
})

it('never replays an unconfirmed write, and a deliberate new import cannot be deleted via its previous ID', async () => {
  call.mockResolvedValueOnce({ data: null, error: { code: '', message: 'connection lost' } })
    .mockResolvedValue({ data: null, error: null })
  await expect(importShelfSticker('alice', file)).rejects.toMatchObject({ code: 'saveUnknown' })
  expect(call).toHaveBeenCalledTimes(1)
  const firstId = call.mock.calls[0]![1].p_id
  await removeShelfSticker('alice', firstId)
  await importShelfSticker('alice', file) // Explicit second user action.
  expect(call.mock.calls[2]![1].p_id).not.toBe(firstId)
  await removeShelfSticker('alice', firstId)
  expect(call.mock.calls[3]![1].p_id).not.toBe(call.mock.calls[2]![1].p_id)
})

it('a delayed list cannot overwrite a post-delete cache', async () => {
  let resolve!: (data: unknown) => void
  call.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    .mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: [], error: null })
  const stale = listShelfStickers('alice')
  await removeShelfSticker('alice', id)
  await listShelfStickers('alice')
  resolve({ data: [label], error: null })
  await stale
  expect(cachedShelfStickers('alice')).toEqual([])
})

it('coalesces overlapping manifest requests for the same session without extending cache freshness', async () => {
  let resolve!: (data: unknown) => void
  call.mockImplementationOnce(() => new Promise(r => { resolve = r }))
  const [a, b] = [listShelfStickers('alice'), listShelfStickers('alice')]
  expect(call).toHaveBeenCalledTimes(1)
  resolve({ data: [], error: null })
  expect(await a).toEqual(await b)
  call.mockResolvedValueOnce({ data: [], error: null })
  await listShelfStickers('alice')
  expect(call).toHaveBeenCalledTimes(2)
})

it('drops cached private thumbnails when the server revokes access without a local account change', async () => {
  call.mockResolvedValueOnce({ data: [label], error: null })
    .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'not permitted' } })
  await listShelfStickers('alice')
  await expect(listShelfStickers('alice')).rejects.toMatchObject({ code: 'account' })
  expect(cachedShelfStickers('alice')).toBeUndefined()
})
