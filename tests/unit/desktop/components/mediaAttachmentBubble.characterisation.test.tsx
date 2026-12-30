// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { attachmentEnvelope, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { ORIGINAL_CHANGED } from '@gugu/core/cloud/declaredUploads'
import { MediaAttachmentBubble } from '@/components/chat/MediaAttachmentBubble'
import { adoptSentFile, forgetSentFiles, holdSentFile, replaceSentFile } from '@/lib/sentFileCopies'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const state = vi.hoisted(() => ({
  reading: vi.fn(),
  upload: vi.fn(),
  localCopy: vi.fn(),
  image: vi.fn(),
  registerImage: vi.fn(),
  openImage: vi.fn(),
  follow: vi.fn(() => true),
}))

vi.mock('@/lib/replica', async original => ({
  ...await original<typeof import('@/lib/replica')>(),
  useReplica: state.reading,
}))
vi.mock('@/lib/attachmentUploadProgress', () => ({ useAttachmentUploadProgress: state.upload }))
vi.mock('@/lib/attachmentBytes', async original => ({
  ...await original<typeof import('@/lib/attachmentBytes')>(),
  useAttachmentObjectUrl: state.image,
  registerAttachmentImage: state.registerImage,
}))
vi.mock('@/lib/imageViewer', async original => ({
  ...await original<typeof import('@/lib/imageViewer')>(),
  openImageFromThumb: state.openImage,
}))
vi.mock('@/lib/guguLinks', async original => ({
  ...await original<typeof import('@/lib/guguLinks')>(),
  followLink: state.follow,
}))
vi.mock('@/lib/sentFileCopies', async original => ({
  ...await original<typeof import('@/lib/sentFileCopies')>(),
  sentFileCopy: state.localCopy,
}))
vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, values?: { n?: number }) => values?.n === undefined ? key : `${key} ${values.n}`,
  }),
}))

const sent = (id: string) => ({ id, chat_id: 'chat' }) as MessageItem

const file: ParsedAttachment = {
  kind: 'file',
  fileName: 'minutes.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 808,
  source: { kind: 'item', itemId: 'minutes' },
}

const photo: ParsedAttachment = {
  ...file,
  kind: 'image',
  fileName: 'preview.png',
  mimeType: 'image/png',
}

let view: ReturnType<typeof createReactHarness>
beforeEach(() => {
  vi.resetAllMocks()
  state.reading.mockReturnValue({ state: 'loading' })
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    disconnect() {}
  })
  view = createReactHarness()
})
afterEach(() => {
  view.cleanup()
  vi.unstubAllGlobals()
})

function openButton() {
  return view.container.querySelector<HTMLButtonElement>('[data-pane-opener]')!
}

it('offers the captured retry and reason for a failed upload', async () => {
  const retry = vi.fn()
  state.reading.mockReturnValue({ state: 'value', value: { status: 'failed' } })
  state.upload.mockReturnValue({ failed: true, reason: ORIGINAL_CHANGED, retry })
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={file} message={sent('failed')} isMine />)
  expect(openButton().textContent).toContain('attachmentView.uploadOriginalChanged')
  openButton().click()
  expect(retry).toHaveBeenCalledOnce()
})

it('disables opening a file when the metadata read fails', async () => {
  state.reading.mockReturnValue({ state: 'error', error: new Error('read failed') })
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={file} message={sent('failed-read')} isMine={false} />)
  expect(view.container.querySelector('[data-attachment-unavailable]')).not.toBeNull()
  expect(openButton().disabled).toBe(true)
  expect(openButton().textContent).toContain('attachmentView.fileUnavailable')
})

it('keeps an old local preview unavailable after its bytes are gone', async () => {
  const meta: ParsedAttachment = { ...file, source: { kind: 'url', url: 'blob:old-preview' } }
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={meta} message={sent('old-preview')} isMine />)
  expect(state.localCopy).toHaveBeenCalledWith(meta.source)
  expect(openButton().disabled).toBe(true)
  expect(openButton().textContent).toContain('attachmentView.fileUnavailable')
})

it('says a read-only file is read-only', async () => {
  state.reading.mockReturnValue({ state: 'value', value: { status: 'ready', revision: { source: 'managed-object', item_id: 'minutes', file_name: 'minutes.pdf', content_type: 'application/pdf', size_bytes: 808, sha256: 'a'.repeat(64), read_only: true } } })
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={file} message={sent('read-only')} isMine={false} onOpenFile={vi.fn()} />)
  expect(openButton().textContent).toContain('attachmentView.readOnly')
})

it.each([
  ['PDF', 'application/octet-stream', ''],
  ['txt', 'application/octet-stream', ''],
  ['notes.PDF', 'application/octet-stream', 'pdf'],
  ['PDF', 'text/plain; charset=utf-8', 'text'],
  ['notes', 'application/pdf', 'pdf']
])('labels %s from a declared type or a real suffix (%s)', async (fileName, mimeType, type) => {
  const revision = { source: 'managed-object' as const, item_id: 'minutes', file_name: fileName, content_type: mimeType, size_bytes: 808, sha256: 'a'.repeat(64) }
  const meta: ParsedAttachment = { ...file, fileName, mimeType, fileMetadata: { status: 'ready', revision } }
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={meta} message={sent('file-type')} isMine={false} onOpenFile={vi.fn()} />)
  expect(openButton().getAttribute('aria-label')).toBe(fileName)
  const details = openButton().querySelector('.gg-file-row-detail')?.textContent
  expect(details).toContain('808')
  if (type) expect(details).toContain(`attachmentView.types.${type}`)
  else expect(details).not.toContain('attachmentView.types.')
})

it('shows the file as it is now: its current name and size, not the ones it was sent with', async () => {
  const renamed: ParsedAttachment = { ...file, fileMetadata: { status: 'ready', revision: { source: 'managed-object', item_id: 'minutes', file_name: 'minutes-final.pdf', content_type: 'application/pdf', size_bytes: 2048, sha256: 'b'.repeat(64) } } }
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={renamed} message={sent('renamed')} isMine={false} onOpenFile={vi.fn()} />)
  expect(openButton().textContent).toContain('minutes-final.pdf')
  expect(openButton().textContent).not.toContain('minutes.pdf')
})

it('shows a text document as its own read last found it, over what its message\'s row says', async () => {
  const notes: ParsedAttachment = { ...file, fileName: 'notes.md', mimeType: 'text/markdown', sizeBytes: 12, source: { kind: 'item', itemId: 'notes' },
    fileMetadata: { status: 'ready', revision: { source: 'live-document', item_id: 'notes', file_name: 'notes.md', content_type: 'text/markdown', size_bytes: 12, sha256: 'a'.repeat(64) } } }
  state.reading.mockReturnValue({ state: 'value', value: { status: 'ready', revision: { source: 'live-document', item_id: 'notes', file_name: 'notes.md', content_type: 'text/markdown', size_bytes: 2048, sha256: 'b'.repeat(64) } } })
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={notes} message={sent('edited')} isMine={false} onOpenFile={vi.fn()} />)
  expect(view.container.querySelector('[data-attachment-unavailable]')).toBeNull()
  expect(openButton().disabled).toBe(false)
  expect(openButton().textContent).toContain('2.0 KB')
  expect(openButton().textContent).not.toContain('12 B')
})

it('passes the file to open and keeps download separate', async () => {
  const onOpenFile = vi.fn()
  const onDownload = vi.fn()
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={file} message={sent('pinned')} isMine={false}
    onOpenFile={onOpenFile} onDownload={onDownload} />)
  expect(openButton().textContent).not.toContain('attachmentView.readOnly')
  openButton().click()
  expect(onOpenFile).toHaveBeenCalledExactlyOnceWith(file)
  expect(onDownload).not.toHaveBeenCalled()
  view.container.querySelector<HTMLButtonElement>('button[aria-label="chatArea.filePreview.download"]')!.click()
  expect(onDownload).toHaveBeenCalledOnce()
  expect(onOpenFile).toHaveBeenCalledOnce()
})

it('registers the ready thumbnail and opens it from the picture button', async () => {
  const unregister = vi.fn()
  state.registerImage.mockReturnValue(unregister)
  state.image.mockReturnValue({ status: 'ready', objectUrl: 'blob:preview', retry: vi.fn() })
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={photo} message={sent('image')} chatId="chat" isMine={false} />)
  const image = view.container.querySelector<HTMLImageElement>('img[alt="preview.png"]')!
  expect(image.getAttribute('src')).toBe('blob:preview')
  expect(state.registerImage).toHaveBeenCalledExactlyOnceWith(image, photo.source, {
    name: photo.fileName,
    contentType: photo.mimeType,
  }, { chatId: 'chat', messageId: 'image' }, undefined)
  image.closest('button')!.click()
  expect(state.openImage).toHaveBeenCalledExactlyOnceWith(image)
  await view.render(null)
  expect(unregister).toHaveBeenCalledOnce()
})

it('keeps the same picture on screen when a photo is delivered as its smaller copy, and draws another one once the file is replaced', async () => {
  const item = (size_bytes: number, sha256: string): ParsedAttachment => ({ ...photo, fileName: 'preview.jpg', mimeType: 'image/jpeg', sizeBytes: size_bytes, source: { kind: 'item', itemId: 'photo' },
    fileMetadata: { status: 'ready', revision: { source: 'managed-object', item_id: 'photo', file_name: 'preview.jpg', content_type: 'image/jpeg', size_bytes, sha256 } } })
  const image = () => view.container.querySelector('img')
  const draw = (meta: ParsedAttachment) => renderWithAppProviders(view, <MediaAttachmentBubble meta={meta} message={sent('compressed')} isMine />)
  state.localCopy.mockReturnValue(new Blob())
  state.image.mockReturnValue({ status: 'ready', objectUrl: 'blob:whole', retry: vi.fn() })
  holdSentFile('compressed', new File(['the whole photo'], 'preview.png', { type: 'image/png' }), 'blob:whole', undefined, () => {})
  await draw({ ...photo, sizeBytes: 15, source: { kind: 'url', url: 'blob:whole' } })
  const sending = image()
  expect(sending).not.toBeNull()
  replaceSentFile('compressed', new File(['small'], 'preview.jpg', { type: 'image/jpeg' }))
  const sha256 = 'a'.repeat(64)
  // Its row may come before the receipt does, and stays the same one after it.
  await draw(item(5, sha256))
  expect(image()).toBe(sending)
  adoptSentFile('compressed', { ...sent('compressed'), content_type: 'attachment', file_item_id: 'photo', content: attachmentEnvelope('preview.jpg', 5, 'image/jpeg') } as MessageItem, sha256)
  await draw(item(5, sha256))
  expect(image()).toBe(sending)
  await draw(item(9, 'b'.repeat(64)))
  expect(image()).not.toBe(sending)
  forgetSentFiles()
})

it('keeps an expired original’s image preview and explains when it is clicked', async () => {
  const toast = vi.fn()
  state.image.mockReturnValue({ status: 'expired', objectUrl: 'blob:retained-preview', retry: vi.fn() })
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={photo} message={sent('expired')} isMine={false} />, { toast })
  const unavailable = view.container.querySelector('[data-attachment-unavailable]')!
  const image = unavailable.querySelector('img')!
  expect(image.getAttribute('src')).toBe('blob:retained-preview')
  image.closest('button')!.click()
  expect(toast).toHaveBeenCalledExactlyOnceWith('attachmentView.originalExpired', 'info')
  expect(state.openImage).not.toHaveBeenCalled()
})

it('keeps an undelivered image pending with the sender upload message', async () => {
  state.image.mockReturnValue({ status: 'pending', retry: vi.fn() })
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={photo} message={sent('pending')} isMine={false} />)
  expect(view.container.querySelector('[data-attachment-pending]')?.textContent).toBe('attachmentView.senderUploading')
  expect(state.registerImage).not.toHaveBeenCalled()
})

it('follows a caption link from its message, so it opens in the chat the message is in', async () => {
  const message = sent('captioned')
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={{ ...file, caption: '[plan](gugu-file://plan-id)' }} message={message} isMine={false} />)
  view.container.querySelector<HTMLAnchorElement>('a[href="gugu-file://plan-id"]')!.click()
  expect(state.follow).toHaveBeenCalledExactlyOnceWith('gugu-file://plan-id', { message })
})

// A video's cover is read once it is near the screen, whatever its source: not only a file the app reads metadata of.
it.each<[string, ParsedAttachment['source']]>([
  ['still sending', { kind: 'url', url: 'blob:sending' }],
  ['in a session', { kind: 'session-file', sessionId: 'session', path: 'clip.mp4', sha256: 'a'.repeat(64) }],
  ['at a web address', { kind: 'url', url: 'https://files.invalid/clip.mp4' }],
  ['in the chat folder', { kind: 'item', itemId: 'clip' }],
])('reads the cover of a video %s once it is near the screen', async (_case, source) => {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe() { this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
    disconnect() {}
  })
  state.localCopy.mockReturnValue(new Blob())
  const video: ParsedAttachment = { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 5, source }
  await renderWithAppProviders(view, <MediaAttachmentBubble meta={video} message={sent('video')} isMine />)
  expect(view.container.querySelector('[data-testid="message-attachment-video"]')).not.toBeNull()
  // The cover's read is keyed by the source, the file's state, the source and its metadata.
  await vi.waitFor(() => expect(state.reading.mock.calls.some(([, key]) => key?.length === 4 && key[2] === source)).toBe(true))
})
