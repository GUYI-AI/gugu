import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { deleteStickerWithUndo, enqueuePickedStickers, savePickedStickers } from '@/components/chat/sticker-library/stickerShelfMutations'
import { StickerShelfError } from '@/lib/stickers/customStickerImage'

const mocks = vi.hoisted(() => ({ prepare: vi.fn(), write: vi.fn(), remove: vi.fn(), notify: vi.fn(), read: vi.fn(), update: vi.fn(), signal: new AbortController() }))
vi.mock('@/lib/stickers/stickerImageDescription', () => ({ describeStickerBatch: vi.fn().mockResolvedValue(undefined), cancelStickerDescription: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string, data: object = {}) => key + JSON.stringify(data) } }))
vi.mock('@/lib/notices', () => ({ notify: mocks.notify }))
vi.mock('@/lib/stickers/customStickerImage', () => ({
  StickerShelfError: class extends Error { constructor(readonly code: string) { super(code) } },
  prepareSticker: mocks.prepare, safeStickerName: (s: string) => s,
}))
vi.mock('@/lib/stickers/stickerLibraryRepository', () => ({
  stickerOwnerSignal: () => mocks.signal.signal, writeOneSticker: mocks.write, removeSticker: mocks.remove,
  readStickerUndoCopy: mocks.read, updateSticker: mocks.update,
}))
const files = (count: number) => Array.from({ length: count }, (_, n) => new File(['pixels'], `${n}.png`, { type: 'image/png' }))
beforeEach(() => {
  mocks.signal = new AbortController()
  vi.stubGlobal('window', { electronAPI: undefined })
  mocks.notify.mockReset(); mocks.prepare.mockReset(); mocks.write.mockReset(); mocks.remove.mockReset()
  mocks.read.mockReset(); mocks.update.mockReset().mockResolvedValue('ok')
  mocks.prepare.mockImplementation(async (f: File) => ({ name: f.name, picture: f, thumbnail: f }))
  mocks.write.mockImplementation(async (_owner: string, item: { id: string }) => ({ id: item.id, status: 'imported' }))
  mocks.remove.mockResolvedValue('ok')
})
afterEach(() => vi.unstubAllGlobals())

it('saves multiple picks serially through one pipeline, announces once and undoes only new IDs', async () => {
  mocks.write.mockImplementationOnce(async (_o, item) => ({ id: item.id, status: 'duplicate', existingId: 'old' }))
  mocks.prepare.mockImplementationOnce(async () => { throw new StickerShelfError('format') })
  const refresh = vi.fn()
  expect(await savePickedStickers('owner', files(4), undefined, refresh)).toBe(2)
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(mocks.notify).toHaveBeenCalledOnce()
  const notice = mocks.notify.mock.calls[0]![0]
  expect(notice.title).toContain('batchSaved{"ns":"stickerLibrary","count":2}'); expect(notice.title).toContain('batchDuplicate{"ns":"stickerLibrary","count":1}')
  expect(notice.title).toContain('batchFailed{"ns":"stickerLibrary","count":1}'); expect(notice.title).toContain('statuses.format')
  notice.action.onClick(); notice.action.onClick()
  await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(2))
  const newIds = mocks.write.mock.calls.slice(1).map(call => call[1].id)
  expect(mocks.remove.mock.calls.map(call => call[1].id)).toEqual(newIds)
})

it('caps even a pick of more than 240 files at 60 and reports the remainder', async () => {
  expect(await savePickedStickers('owner', files(241))).toBe(60)
  expect(mocks.prepare).toHaveBeenCalledTimes(60)
  expect(mocks.notify).toHaveBeenCalledOnce()
  expect(mocks.notify.mock.calls[0]![0].title).toContain('batchFailed{"ns":"stickerLibrary","count":181}')
})

it('skips an edited item but still undoes the other new items in the same batch', async () => {
  await savePickedStickers('owner', files(2))
  mocks.remove.mockResolvedValueOnce('conflict')
  mocks.notify.mock.calls[0]![0].action.onClick()
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledTimes(2))
  expect(mocks.remove).toHaveBeenCalledTimes(2)
  expect(mocks.notify.mock.lastCall?.[0]).toMatchObject({ tier: 'warning', title: expect.stringContaining('mutations.conflict') })
})

it('discards an old batch undo after account switch, even if the notice is still visible', async () => {
  await savePickedStickers('owner', files(1))
  mocks.signal.abort()
  mocks.notify.mock.calls[0]![0].action.onClick()
  expect(mocks.remove).not.toHaveBeenCalled()
  expect(mocks.notify).toHaveBeenCalledOnce()
})

it('reports quota/offline failures in the batch without losing already saved images', async () => {
  mocks.write.mockResolvedValueOnce({ status: 'imported', id: 'new' }).mockResolvedValueOnce({ status: 'full', id: 'full' })
    .mockRejectedValueOnce(new Error('offline'))
  expect(await savePickedStickers('owner', files(3))).toBe(1)
  const title = mocks.notify.mock.calls[0]![0].title
  expect(title).toContain('batchFailed{"ns":"stickerLibrary","count":2}'); expect(title).not.toContain('batchDuplicate'); expect(title).toContain('mutations.full'); expect(title).toContain('faults.offline')
})

it('stops on an account switch mid-batch without showing old-account undo', async () => {
  mocks.write.mockImplementationOnce(async (_owner, item) => { mocks.signal.abort(); return { id: item.id, status: 'imported' } })
  await savePickedStickers('owner', files(3))
  expect(mocks.write).toHaveBeenCalledOnce(); expect(mocks.notify).not.toHaveBeenCalled()
})

it('keeps local OCR fallback; no OCR or a failed OCR does not lose a saved image', async () => {
  const recognizeStickerText = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(' Party  cat ')
  vi.stubGlobal('window', { electronAPI: { recognizeStickerText } })
  expect(await savePickedStickers('owner', files(2))).toBe(2)
  expect(mocks.write.mock.calls[0]![1].name).toBe('0.png')
  expect(mocks.write.mock.calls[1]![1].name).toBe('Party cat')
})


it('queues independent picker calls in order and drops an aborted sign-in generation', async () => {
  let release!: () => void
  let active!: () => void
  const entered = new Promise<void>(resolve => { active = resolve })
  const blocked = new Promise<void>(resolve => { release = resolve })
  mocks.prepare.mockImplementationOnce(async (file: File) => {
    active()
    await blocked
    return { name: file.name, picture: file, thumbnail: file }
  })
  const first = enqueuePickedStickers('owner', files(1), () => {})
  await entered
  const second = enqueuePickedStickers('owner', files(1), () => {})
  expect(mocks.prepare).toHaveBeenCalledOnce()
  mocks.signal.abort()
  release()
  await expect(Promise.all([first, second])).resolves.toEqual([0, 0])
  expect(mocks.prepare).toHaveBeenCalledOnce()
  expect(mocks.write).not.toHaveBeenCalled()
  expect(mocks.notify).not.toHaveBeenCalled()
})


const original = new Blob(['original encoded bytes'], { type: 'image/webp' })
const item = { id: 'original', revision: 3, name: 'Cat', tags: ['hello'], collectionId: null, favorite: true,
  thumbnail: new Blob(['original thumbnail'], { type: 'image/png' }), addedAt: '2026-12-01T00:00:00Z', lastPickedAt: null }
const metadata = { description: 'A cat waves', search_terms: ['cat', 'hi'], usage_scenarios: ['greeting'], image_text: 'Hello!' }

it('hard-deletes after reading the copy, then re-saves exact original derivatives and all descriptions once', async () => {
  mocks.read.mockResolvedValue({ picture: original, metadata })
  const refreshed = vi.fn()
  expect(await deleteStickerWithUndo('owner', item, mocks.signal.signal, refreshed)).toBe('ok')
  expect(mocks.read.mock.invocationCallOrder[0]).toBeLessThan(mocks.remove.mock.invocationCallOrder[0]!)
  expect(mocks.remove).toHaveBeenCalledOnce()
  expect(mocks.write).not.toHaveBeenCalled()
  const toast = mocks.notify.mock.calls[0]![0]
  expect(toast.duration).toBe(8000)
  toast.action.onClick(); toast.action.onClick()
  await vi.waitFor(() => expect(refreshed).toHaveBeenCalledOnce())
  expect(mocks.write).toHaveBeenCalledOnce()
  const copy = mocks.write.mock.calls[0]![1]
  expect(copy).toMatchObject({ name: item.name, tags: item.tags, metadata })
  expect(copy.picture).toBe(original); expect(copy.thumbnail).toBe(item.thumbnail)
  expect(copy.id).not.toBe(item.id)
  expect(mocks.update).toHaveBeenCalledWith('owner', { id: copy.id, revision: 1 }, expect.objectContaining({ favorite: true }), expect.any(AbortSignal))
  expect(mocks.notify.mock.lastCall?.[0]).toMatchObject({ tier: 'success', title: expect.stringContaining('deleteUndone') })
})
it.each(['onAutoClose', 'onDismiss', 'account switch'])('discards the transient delete snapshot on %s', async event => {
  mocks.read.mockResolvedValue({ picture: original, metadata })
  await deleteStickerWithUndo('owner', item, mocks.signal.signal, vi.fn())
  const toast = mocks.notify.mock.calls[0]![0]
  if (event === 'account switch') mocks.signal.abort()
  else toast[event]()
  toast.action.onClick()
  expect(mocks.write).not.toHaveBeenCalled()
})
it('reports a failed re-save honestly and cannot retry the used undo', async () => {
  mocks.read.mockResolvedValue({ picture: original, metadata })
  mocks.write.mockResolvedValueOnce({ id: 'new', status: 'full' })
  const refreshed = vi.fn()
  await deleteStickerWithUndo('owner', item, mocks.signal.signal, refreshed)
  const undo = mocks.notify.mock.calls[0]![0].action
  undo.onClick(); undo.onClick()
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledTimes(2))
  expect(mocks.notify.mock.lastCall?.[0]).toMatchObject({ tier: 'warning', title: expect.stringContaining('mutations.full') })
  expect(mocks.write).toHaveBeenCalledOnce()
  expect(refreshed).not.toHaveBeenCalled()
})
it('does not show an undo if reading or deleting the old row failed', async () => {
  mocks.read.mockRejectedValueOnce(new Error('read failed')).mockResolvedValueOnce({ picture: original, metadata })
  mocks.remove.mockResolvedValueOnce('conflict')
  await expect(deleteStickerWithUndo('owner', item, mocks.signal.signal, vi.fn())).rejects.toThrow('read failed')
  expect(mocks.remove).not.toHaveBeenCalled()
  await expect(deleteStickerWithUndo('owner', item, mocks.signal.signal, vi.fn())).resolves.toBe('conflict')
  expect(mocks.notify).not.toHaveBeenCalled()
})
