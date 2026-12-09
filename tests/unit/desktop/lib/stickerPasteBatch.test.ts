import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { enqueuePickedStickers, savePickedStickers } from '@/components/chat/sticker-library/stickerShelfMutations'
import { StickerShelfError } from '@/lib/stickers/customStickerImage'

const mocks = vi.hoisted(() => ({ prepare: vi.fn(), write: vi.fn(), remove: vi.fn(), notify: vi.fn(), signal: new AbortController() }))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string, data: object = {}) => key + JSON.stringify(data) } }))
vi.mock('@/lib/notices', () => ({ notify: mocks.notify }))
vi.mock('@/lib/stickers/customStickerImage', () => ({
  StickerShelfError: class extends Error { constructor(readonly code: string) { super(code) } },
  prepareSticker: mocks.prepare, safeStickerName: (s: string) => s,
}))
vi.mock('@/lib/stickers/stickerLibraryRepository', () => ({
  stickerOwnerSignal: () => mocks.signal.signal, writeOneSticker: mocks.write, removeSticker: mocks.remove,
  restoreSticker: vi.fn(),
}))
const files = (count: number) => Array.from({ length: count }, (_, n) => new File(['pixels'], `${n}.png`, { type: 'image/png' }))
beforeEach(() => {
  mocks.signal = new AbortController()
  vi.stubGlobal('window', { electronAPI: undefined })
  mocks.notify.mockReset(); mocks.prepare.mockReset(); mocks.write.mockReset(); mocks.remove.mockReset()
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

it('caps a pick at the shared 60-image bound and reports the remainder', async () => {
  expect(await savePickedStickers('owner', files(62))).toBe(60)
  expect(mocks.prepare).toHaveBeenCalledTimes(60)
  expect(mocks.notify).toHaveBeenCalledOnce()
  expect(mocks.notify.mock.calls[0]![0].title).toContain('batchFailed{"ns":"stickerLibrary","count":2}')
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
