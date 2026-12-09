import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import { publishRendererSession } from '@/lib/sessionPublication'
import { addImportFiles, executeImport } from '@/components/chat/sticker-library/stickerImportPlan'
import {
  listStickerPage, reconcileStickerImport, removeSticker, stageStickerFile, updateSticker, uploadStickerBatch,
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

it('validates file queue boundaries and stops before later chunks when acknowledgement is ambiguous', async () => {
  const selected = addImportFiles([], Array.from({ length: 61 }, () => file))
  expect(selected.rows).toHaveLength(60)
  expect(selected.limit).toBe('maxQueue')
  expect(addImportFiles([], [new File([], 'empty.png')]).rows[0]?.status).toBe('size')

  const events: [string, string][] = []
  call.mockResolvedValueOnce({ data: null, error: { code: '', message: 'network failed' } })
  await expect(executeImport('alice', selected.rows, { signal: new AbortController().signal,
    prepareFields: entry => ({ name: entry.name, tags: [], collectionId: null }), report: (key, status) => { events.push([key, status]) },
  })).rejects.toMatchObject({ code: 'uncertain' })
  expect(call).toHaveBeenCalledTimes(1)
  expect(events.filter(([, status]) => status === 'unknown')).toHaveLength(6)
  expect(events.some(([key]) => key === selected.rows[6]?.id)).toBe(false)
})

it('does not start a writable request if the explicit chat-image pre-commit authorization is revoked', async () => {
  const [row] = addImportFiles([], [file]).rows
  const denied = { code: 'sourceChanged' }
  const statuses: string[] = []
  await expect(executeImport('alice', [row!], {
    signal: new AbortController().signal, beforeCommit: async () => { throw denied },
    prepareFields: entry => ({ name: entry.name, tags: [], collectionId: null }), report: (_key, status) => { statuses.push(status) },
  })).rejects.toEqual(denied)
  expect(statuses).toEqual(['working', 'queued'])
  expect(call).not.toHaveBeenCalled()
})
