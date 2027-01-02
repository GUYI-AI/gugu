// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'

const { saved } = vi.hoisted(() => ({ saved: vi.fn(async () => ({ saved: true })) }))
vi.mock('@/lib/files/download', () => ({ downloadBlob: saved }))
const { messageFileActions } = await import('./messageFileActions')

// @@@message-menu-file: a file's rows come from what the file is and where its bytes are, wherever it is drawn.
const handlers = (copy = vi.fn()) => ({ hasWords: true, mobile: false, failed: vi.fn(), close: vi.fn(), copy })
const bytes = new Blob(['x'])

it('a picture is copied and downloaded from its own bytes; without a chat it has no sticker', async () => {
  const copy = vi.fn()
  const rows = messageFileActions({ fileName: 'photo.png', read: async () => bytes }, handlers(copy))
  expect(rows.about).toBe('image')
  expect(rows.stickerSource).toBeUndefined()
  rows.copyAttachment!()
  expect(copy).toHaveBeenCalledTimes(1)
  rows.onDownload!()
  await vi.waitFor(() => expect(saved).toHaveBeenCalledWith(bytes, 'photo.png', expect.anything(), expect.any(AbortSignal), expect.any(Function)))
})

it('a file has the file rows; a file with nothing to read offers no Download', () => {
  expect(messageFileActions({ fileName: 'notes.txt', read: async () => bytes }, handlers())).toMatchObject({ about: 'file', onDownload: expect.any(Function) })
  const gone = messageFileActions({ fileName: 'notes.txt' }, handlers())
  expect(gone.about).toBe('file')
  expect(gone.onDownload).toBeUndefined()
  expect(messageFileActions({ fileName: 'clip.mp4', read: async () => bytes }, handlers()).about).toBe('file')
})

it('a file with no words around it (a task\'s upload) still has its rows enabled: they act on the file', async () => {
  const { messageActionItems } = await import('./messageActionItems')
  const rows = messageFileActions({ fileName: 'Image 1', mimeType: 'image/*', read: async () => bytes }, handlers())
  const items = messageActionItems({ content: '', isRetracted: false, about: rows.about, onCopy: rows.copyAttachment, onDownload: rows.onDownload },
    ((key: string) => key) as never)
  expect(items.map(item => [item.key, !!item.disabled])).toEqual([['copy', false], ['download', false]])
})

it('offers the chat folder only for an item and never for a message-only file or a phone', () => {
  const source = { kind: 'item' as const, itemId: 'chosen' }
  const file = { source, chatId: 'room', fileName: 'clip.mp4', read: async () => bytes }
  const showInFolder = vi.fn()
  vi.stubGlobal('electronAPI', {})
  try {
    const desktop = { ...handlers(), showInFolder, group: true }
    const rows = messageFileActions(file, desktop)
    expect(rows.fileSource).toEqual(source)
    rows.onShowInFolder!()
    expect(showInFolder).toHaveBeenCalledExactlyOnceWith('room', 'chosen')
    expect(messageFileActions({ ...file, source: { kind: 'message', messageId: 'sent' } }, desktop).onShowInFolder).toBeUndefined()
    const phone = messageFileActions(file, { ...desktop, mobile: true })
    expect(phone.onShowInFolder).toBeUndefined()
    expect(phone.fileSource).toBeUndefined()
  } finally { vi.unstubAllGlobals() }
})
