// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { MessageActionItem } from '@/components/chat/messageActionItems'
import type { PreviewFile } from '@/components/chat/useMessageFilePreview'
import { FilePreviewHost } from '@/components/chat/filePreviewHost'

// 字节、链接、交给系统应用都经 lib/attachmentBytes(一个入口);这里把它换掉,判的是预览自己的状态机。
const bytesMocks = vi.hoisted(() => ({
  attachmentBytes: vi.fn(), downloadAttachment: vi.fn(),
  videoAddress: vi.fn(),
  openAttachmentInSystemApp: vi.fn(),
  openAttachmentImage: vi.fn(), openViewerFromClick: vi.fn(), workingCopyImageItem: vi.fn(),
  sourceKeyOf: (source: { kind: string; url?: string }) => `${source.kind}:${source.url ?? ''}`,
}))
const bytesOf = (text: () => Promise<string>) => ({ status: 'ready', blob: { text, arrayBuffer: async () => new ArrayBuffer(0) } })

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children),
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}))
// Every group item uses the same opener; the message does not decide who claims it again.
const appMocks = vi.hoisted(() => ({ openResource: vi.fn(), OpenSuperseded: class extends Error {}, OpenOffline: class extends Error {} }))
vi.mock('@/lib/guguLinks', () => ({ openLinkTarget: appMocks.openResource, OpenSuperseded: appMocks.OpenSuperseded, OpenOffline: appMocks.OpenOffline }))
vi.mock('@/lib/attachmentBytes', () => bytesMocks)
const platformMock = vi.hoisted(() => ({ kind: 'electron', capabilities: { externalFileOpen: true } }))
vi.mock('@/platform', () => ({ platform: platformMock }))
const downloadMocks = vi.hoisted(() => ({ downloadBlob: vi.fn() }))
vi.mock('@/lib/download', () => downloadMocks)
vi.mock('@/components/chat/MessageFilePreviewPanel', () => ({
  MessageFilePreviewPanel: ({ kind, content, actions, onClose, onOpenExternal, unreadableAction, onOpenImage }: { kind: string; content: string | ArrayBuffer | null; actions: MessageActionItem[]; onClose: () => void; onOpenExternal?: () => void; unreadableAction?: React.ReactNode; onOpenImage?: () => void }) =>
    React.createElement('div', { 'data-kind': kind },
      React.createElement('output', { 'data-testid': 'preview-content' }, typeof content === 'string' ? content : ''),
      unreadableAction,
      onOpenImage ? React.createElement('button', { 'data-testid': 'preview-open-image', onClick: onOpenImage }) : null,
      ...actions.map((item) => React.createElement('button', { key: item.key, 'data-testid': `preview-${item.key}`, disabled: item.disabled, onClick: item.onSelect })),
      React.createElement('button', { 'data-testid': 'preview-close', onClick: onClose }),
      onOpenExternal ? React.createElement('button', { 'data-testid': 'preview-external', onClick: onOpenExternal }) : null),
}))

const previewToast = vi.hoisted(() => vi.fn())
vi.mock('@/components/toastContext', () => ({ useToast: () => ({ toast: previewToast }) }))

const { useMessageFilePreview } = await import('@/components/chat/useMessageFilePreview')
const { MessageFilePreview } = await import('@/components/chat/MessageFilePreview')

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((accept) => { resolve = accept })
  return { promise, resolve }
}

const file: PreviewFile = {
  kind: 'file',
  fileName: 'same-file.txt',
  mimeType: 'text/plain',
  sizeBytes: 12,
  source: { kind: 'url', url: 'https://files.test/same-file.txt' },
}

describe('useMessageFilePreview', () => {
  let container: HTMLDivElement
  let root: Root
  let portalTarget: HTMLElement | null = null
  let openPreview: ((file: PreviewFile, message?: MessageItem, restore?: () => void) => void) | undefined
  let closePreview: (() => void) | undefined
  const closeRightSurfaces = vi.fn(), onForward = vi.fn(), toast = vi.fn()
  let mobile = false
  let visible = true
  let readOnly = false

  function Probe() {
    const preview = useMessageFilePreview({
      mobile, readOnly,
      visible,
      closeRightSurfaces, onForward,
      toast,
    })
    openPreview = preview.open
    closePreview = preview.close
    return preview.beside(null)
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    bytesMocks.downloadAttachment.mockResolvedValue(undefined)
    bytesMocks.videoAddress.mockResolvedValue({ videoUrl: 'https://cdn.test/signed', expiresAt: Date.now() + 60_000, release: vi.fn() })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    portalTarget?.remove()
    portalTarget = null
    mobile = false
    visible = true
    readOnly = false
    platformMock.capabilities.externalFileOpen = true
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it.each([false, true])('opens images without creating or closing a file panel (mobile=%s)', async (phone) => {
    mobile = phone
    await act(async () => { root.render(React.createElement(Probe)) })
    const image: PreviewFile = { ...file, fileName: 'photo.png', mimeType: 'image/png', source: { kind: 'item', itemId: 'image' } }
    const message = { id: 'message', chat_id: 'chat' } as MessageItem
    act(() => openPreview?.(image, message))
    expect(bytesMocks.openAttachmentImage).toHaveBeenCalledWith(image.source, image.fileName, { chatId: 'chat', messageId: 'message' })
    expect(appMocks.openResource).not.toHaveBeenCalled()
    expect(closeRightSurfaces).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="preview-content"]')).toBeNull()
  })

  it.each([
    ['a group item', { kind: 'item', itemId: 'item-1' }, true],
    ['an old URL attachment', { kind: 'url', url: 'https://files.test/deck.pptx' }, false],
  ] as const)('%s: uses the shared group opener = %s', async (_label, source, toApp) => {
    appMocks.openResource.mockResolvedValue(undefined)
    bytesMocks.attachmentBytes.mockResolvedValue(bytesOf(async () => ''))
    const deck: PreviewFile = { kind: 'file', fileName: '今晚车道进展.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', sizeBytes: 9, source }
    await act(async () => { root.render(React.createElement(Probe)) })
    await act(async () => { openPreview?.(deck) })
    expect(appMocks.openResource).toHaveBeenCalledTimes(toApp ? 1 : 0)
    if (toApp) expect(appMocks.openResource).toHaveBeenCalledWith({ kind: 'file', itemId: 'item-1' }, { message: undefined, restore: expect.any(Function), fileName: deck.fileName })
    expect(closeRightSurfaces).toHaveBeenCalledTimes(toApp ? 0 : 1)
    expect(container.querySelector('[data-testid="preview-content"]') !== null).toBe(!toApp)
  })

  it('passes the originating message into the shared group-file route', async () => {
    appMocks.openResource.mockResolvedValue(undefined)
    const message = { id: 'origin', content: 'attachment' } as MessageItem
    const attachment = { ...file, source: { kind: 'item' as const, itemId: 'group-file' } }
    await act(async () => { root.render(React.createElement(Probe)) })
    const restore = vi.fn()
    await act(async () => { openPreview?.(attachment, message, restore) })
    expect(appMocks.openResource).toHaveBeenCalledWith({ kind: 'file', itemId: 'group-file' }, { message, restore, fileName: attachment.fileName })
    expect(restore).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="preview-content"]')).toBeNull()
  })

  it('uses the built-in preview for a read-only group file and leaves out forwarding', async () => {
    bytesMocks.attachmentBytes.mockResolvedValue(bytesOf(async () => 'body'))
    const message = { id: 'origin', content: 'attachment', retracted_at: null } as MessageItem
    const attachment = { ...file, source: { kind: 'item' as const, itemId: 'group-file' } }
    readOnly = true
    await act(async () => { root.render(React.createElement(Probe)) })

    await act(async () => { openPreview?.(attachment, message) })
    expect(appMocks.openResource).not.toHaveBeenCalled()
    expect(closeRightSurfaces).toHaveBeenCalledOnce()
    expect(container.querySelector('[data-testid="preview-content"]')?.textContent).toBe('body')
    expect(container.querySelector('[data-testid="preview-forward"]')).toBeNull()
  })

  it('reports a group opener failure while ignoring a superseded opening', async () => {
    const attachment = { ...file, source: { kind: 'item' as const, itemId: 'group-file' } }
    appMocks.openResource
      .mockRejectedValueOnce(new appMocks.OpenSuperseded())
      .mockRejectedValueOnce(new Error('Group file unavailable'))
    await act(async () => { root.render(React.createElement(Probe)) })

    await act(async () => { openPreview?.(attachment) })
    expect(appMocks.openResource).toHaveBeenCalledOnce()
    expect(toast).not.toHaveBeenCalled()
    await act(async () => { openPreview?.(attachment) })
    expect(toast).toHaveBeenCalledExactlyOnceWith('无法下载文件', 'error', 'Group file unavailable')
    expect(closeRightSurfaces).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="preview-content"]')).toBeNull()
  })

  it('opens a group file in the built-in preview when its opener could not be asked offline, and only then', async () => {
    bytesMocks.attachmentBytes.mockResolvedValue(bytesOf(async () => 'body'))
    const attachment = { ...file, source: { kind: 'item' as const, itemId: 'group-file' } }
    appMocks.openResource.mockRejectedValueOnce(new appMocks.OpenOffline())
    await act(async () => { root.render(React.createElement(Probe)) })
    await act(async () => { openPreview?.(attachment) })
    expect(toast).not.toHaveBeenCalled()
    expect(closeRightSurfaces).toHaveBeenCalledOnce()
    expect(container.querySelector('[data-testid="preview-content"]')).not.toBeNull()
  })

  it('shows a hosted file in its portal and restores the chat only for a handled Escape', async () => {
    const target = document.body.appendChild(document.createElement('aside'))
    portalTarget = target
    const restore = vi.fn(), onOpenChange = vi.fn()
    bytesMocks.attachmentBytes.mockResolvedValue(bytesOf(async () => 'portal body'))
    const attachment = { ...file, source: { kind: 'item' as const, itemId: 'group-file' } }
    const host = { target, onOpenChange, chatNavigation: true }
    await act(async () => { root.render(React.createElement(FilePreviewHost.Provider, { value: host }, React.createElement(Probe))) })
    await act(async () => { openPreview?.(attachment, undefined, restore) })

    expect(appMocks.openResource).not.toHaveBeenCalled()
    expect(target.querySelector('[data-testid="preview-content"]')?.textContent).toBe('portal body')
    expect(onOpenChange).toHaveBeenLastCalledWith(true)
    const composing = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, cancelable: true })
    await act(async () => { window.dispatchEvent(composing) })
    expect(composing.defaultPrevented).toBe(false)
    expect(restore).not.toHaveBeenCalled()

    const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    await act(async () => { window.dispatchEvent(escape) })
    expect(escape.defaultPrevented).toBe(true)
    expect(restore).toHaveBeenCalledOnce()
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
    expect(target.querySelector('[data-testid="preview-content"]')).toBeNull()
  })

  it('forwards the originating message without downloading or closing the preview; originless previews offer download only', async () => {
    bytesMocks.attachmentBytes.mockResolvedValue(bytesOf(async () => 'file'))
    const message = { id: 'origin', content: 'attachment', retracted_at: null } as MessageItem
    await act(async () => { root.render(React.createElement(Probe)); })
    await act(async () => { openPreview?.(file, message) })
    await act(async () => { (container.querySelector('[data-testid="preview-forward"]') as HTMLButtonElement).click() })
    expect(onForward).toHaveBeenCalledWith(message)
    expect(downloadMocks.downloadBlob).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="preview-content"]')).not.toBeNull()
    await act(async () => { (container.querySelector('[data-testid="preview-download"]') as HTMLButtonElement).click() })
    // A chat's file is saved the way a message's Download saves it (main, on the desktop).
    expect(bytesMocks.downloadAttachment).toHaveBeenCalledWith(file.source, file.fileName)
    await act(async () => { openPreview?.(file) })
    expect(container.querySelector('[data-testid="preview-forward"]')).toBeNull()
    expect(container.querySelector('[data-testid="preview-download"]')).not.toBeNull()
  })

  it('opens HTML through the cached system handoff instead of a browser tab or Downloads', async () => {
    bytesMocks.attachmentBytes.mockResolvedValue(bytesOf(async () => '<h1>page</h1>'))
    const windowOpen = vi.spyOn(window, 'open').mockImplementation(() => null)
    bytesMocks.openAttachmentInSystemApp.mockResolvedValue(undefined)
    const html = { ...file, fileName: 'report.html', mimeType: 'application/octet-stream' }
    await act(async () => { root.render(React.createElement(Probe)) })
    await act(async () => { openPreview?.(html) })
    await act(async () => { (container.querySelector('[data-testid="preview-external"]') as HTMLButtonElement).click() })
    expect(bytesMocks.openAttachmentInSystemApp).toHaveBeenCalledWith(html.source, html.fileName, undefined)
    expect(downloadMocks.downloadBlob).not.toHaveBeenCalled()
    expect(windowOpen).not.toHaveBeenCalled()
    windowOpen.mockRestore()
  })

  it('offers no Open externally where the platform cannot open files', async () => {
    platformMock.capabilities.externalFileOpen = false
    bytesMocks.attachmentBytes.mockResolvedValue(bytesOf(async () => '<h1>page</h1>'))
    await act(async () => { root.render(React.createElement(Probe)) })
    await act(async () => { openPreview?.({ ...file, fileName: 'report.html' }) })
    expect(container.querySelector('[data-testid="preview-content"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="preview-external"]')).toBeNull()
    expect(container.querySelector('[data-testid="preview-download"]')).not.toBeNull()
  })

  it.each([
    ['report', 'report.html'],
    ['report.txt', 'report.txt.html'],
    ['report.HTM', 'report.HTM'],
  ])('opens MIME-declared HTML named %s with an HTML extension', async (fileName, expectedName) => {
    bytesMocks.attachmentBytes.mockResolvedValue(bytesOf(async () => '<h1>page</h1>'))
    bytesMocks.openAttachmentInSystemApp.mockResolvedValue(undefined)
    const html = { ...file, fileName, mimeType: 'text/html' }
    await act(async () => { root.render(React.createElement(Probe)) })
    await act(async () => { openPreview?.(html) })
    await act(async () => { (container.querySelector('[data-testid="preview-external"]') as HTMLButtonElement).click() })
    expect(bytesMocks.openAttachmentInSystemApp).toHaveBeenCalledWith(html.source, expectedName, undefined)
  })

  it('does not let an old request overwrite a newer request for the same file', async () => {
    const stale = deferred<string>()
    const fresh = deferred<string>()
    bytesMocks.attachmentBytes
      .mockResolvedValueOnce(bytesOf(() => stale.promise))
      .mockResolvedValueOnce(bytesOf(() => fresh.promise))

    await act(async () => { root.render(React.createElement(Probe)) })
    await act(async () => {
      openPreview?.(file)
      await Promise.resolve()
    })
    await act(async () => {
      openPreview?.(file)
      await Promise.resolve()
    })

    await act(async () => {
      fresh.resolve('fresh content')
      await fresh.promise
    })
    expect(container.querySelector('[data-testid="preview-content"]')?.textContent).toBe('fresh content')

    await act(async () => {
      stale.resolve('stale content')
      await stale.promise
    })
    expect(container.querySelector('[data-testid="preview-content"]')?.textContent).toBe('fresh content')
  })

  it('an image tab (an agent opened it with open_in_tab) draws the picture; a click on it opens the image viewer', async () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo')
    bytesMocks.attachmentBytes.mockResolvedValue({ status: 'ready', blob: new Blob(['png']) })
    const image: PreviewFile = { ...file, fileName: 'photo.png', mimeType: 'image/png', source: { kind: 'url', url: 'https://files.test/photo.png' } }
    await act(async () => { root.render(React.createElement(MessageFilePreview, { file: image, onClose() {} })) })
    await vi.waitFor(() => expect(container.querySelector('[data-testid="preview-content"]')?.textContent).toBe('blob:photo'))
    expect(container.querySelector('[data-kind]')?.getAttribute('data-kind')).toBe('image')
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="preview-open-image"]')!.click())
    expect(bytesMocks.openAttachmentImage).toHaveBeenCalledWith(image.source, 'photo.png', undefined)
    createObjectURL.mockRestore()
  })

  it('shows unsupported file details without executing it', async () => {
    bytesMocks.openAttachmentInSystemApp.mockResolvedValue(undefined)
    const unsupported: PreviewFile = {
      kind: 'file',
      fileName: 'proof.rtf',
      mimeType: 'application/rtf',
      sizeBytes: 77,
      source: { kind: 'url', url: 'https://files.test/proof.rtf' },
    }

    await act(async () => { root.render(React.createElement(Probe)) })
    await act(async () => {
      openPreview?.(unsupported)
      await Promise.resolve()
    })

    expect(bytesMocks.openAttachmentInSystemApp).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="preview-content"]')).not.toBeNull()
    expect(closeRightSurfaces).toHaveBeenCalledTimes(1)
  })

  // 手机上点视频要能直接播(#6682):进应用内预览、由 <video> 按需取签好的链接,❌ 整段读进内存,❌ 交给系统应用。
  it('previews playable videos in place from the signed link without fetching the whole file', async () => {
    bytesMocks.videoAddress.mockResolvedValue({ videoUrl: 'https://cdn.test/promo?auth_key=1', expiresAt: Date.now() + 60_000, release: async () => {} })
    const video: PreviewFile = { kind: 'file', fileName: 'promo.mp4', mimeType: '', sizeBytes: 9_000_000, source: { kind: 'url', url: 'https://files.test/promo.mp4' } }

    await act(async () => { root.render(React.createElement(Probe)) })
    await act(async () => { openPreview?.(video); await Promise.resolve() })

    expect(container.querySelector('[data-testid="preview-content"]')).not.toBeNull()
    expect(bytesMocks.videoAddress).toHaveBeenCalledWith(video.source)
    expect(bytesMocks.attachmentBytes).not.toHaveBeenCalled()
    expect(bytesMocks.openAttachmentInSystemApp).not.toHaveBeenCalled()
  })

  // 手机上预览盖满整页:安卓返回键先关它,❌ 退回列表时预览还挂着(视频会在看不见的地方接着出声)。
  it('closes the mobile preview on Android back before the page underneath moves', async () => {
    mobile = true
    const { isSheetOpen, NATIVE_BACK_EVENT } = await import('@/components/ui/sheetStack')
    bytesMocks.videoAddress.mockResolvedValue({ videoUrl: 'https://cdn.test/promo', expiresAt: Date.now() + 60_000, release: async () => {} })
    const video: PreviewFile = { kind: 'file', fileName: 'promo.mp4', mimeType: 'video/mp4', sizeBytes: 1, source: { kind: 'url', url: 'https://files.test/promo.mp4' } }
    await act(async () => { root.render(React.createElement(Probe)) })
    await act(async () => { openPreview?.(video); await Promise.resolve() })
    expect(isSheetOpen()).toBe(true)

    const state = window as Window & { __guguNativeBackHandled?: boolean }
    state.__guguNativeBackHandled = false
    await act(async () => { window.dispatchEvent(new CustomEvent(NATIVE_BACK_EVENT)) })
    expect(state.__guguNativeBackHandled).toBe(true)
    expect(container.querySelector('[data-testid="preview-content"]')).toBeNull()
    expect(isSheetOpen()).toBe(false)
  })

  // 聊天页只是隐藏不卸载:退回列表 / 换 tab 时预览要跟着关,否则它吃掉下一次返回键、视频在后台出声。
  it('closes the mobile preview when its chat page is hidden', async () => {
    mobile = true
    const { isSheetOpen } = await import('@/components/ui/sheetStack')
    await act(async () => { root.render(React.createElement(Probe)) })
    await act(async () => { openPreview?.({ ...file, fileName: 'promo.mp4', mimeType: 'video/mp4' }); await Promise.resolve() })
    expect(isSheetOpen()).toBe(true)

    visible = false
    await act(async () => { root.render(React.createElement(Probe)) })
    expect(container.querySelector('[data-testid="preview-content"]')).toBeNull()
    expect(isSheetOpen()).toBe(false)
  })

  it('leaves Android back to the page on desktop-width layouts', async () => {
    const { isSheetOpen } = await import('@/components/ui/sheetStack')
    await act(async () => { root.render(React.createElement(Probe)) })
    await act(async () => { openPreview?.({ ...file, fileName: 'promo.mp4', mimeType: 'video/mp4' }); await Promise.resolve() })
    expect(container.querySelector('[data-testid="preview-content"]')).not.toBeNull()
    expect(isSheetOpen()).toBe(false)
  })

  it.each([
    ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'], ['m4a', 'audio/x-m4a'],
    ['wav', 'audio/wav'], ['wav', 'audio/x-wav'], ['ogg', 'audio/ogg'],
  ])('recognizes audio by .%s or %s independently', async (suffix, mime) => {
    const { classifyDocumentPreview } = await import('@/components/chat/documentPreview')
    expect(classifyDocumentPreview({ fileName: 'track.' + suffix.toUpperCase(), mimeType: 'application/octet-stream' })).toBe('audio')
    expect(classifyDocumentPreview({ fileName: 'track', mimeType: mime.toUpperCase() + '; codecs=test' })).toBe('audio')
  })

  it('classifies only browser-playable video containers as in-app video', async () => {
    const { classifyDocumentPreview } = await import('@/components/chat/documentPreview')
    expect(classifyDocumentPreview({ fileName: 'promo.mp4', mimeType: 'video/mp4' })).toBe('video')
    expect(classifyDocumentPreview({ fileName: 'clip.MOV', mimeType: '' })).toBe('video')
    expect(classifyDocumentPreview({ fileName: 'screen-recording', mimeType: 'video/webm' })).toBe('video')
    // 容器三个宿主都放不了的,照旧交给系统应用。
    expect(classifyDocumentPreview({ fileName: 'old.avi', mimeType: 'video/x-msvideo' })).toBe('unsupported')
    expect(classifyDocumentPreview({ fileName: 'movie.mkv', mimeType: 'video/x-matroska' })).toBe('unsupported')
  })

  // 话题分栏里点开文件:预览顶替分栏;用户点 × 关预览 ⇒ 分栏回来。被别的面板挤掉(程序性 close)⇒ 不回来。
  it('restores what the preview displaced only when the user closes it', async () => {
    bytesMocks.attachmentBytes.mockResolvedValue(bytesOf(async () => 'body'))
    const restore = vi.fn()
    await act(async () => { root.render(React.createElement(Probe)) })

    await act(async () => { openPreview?.(file, undefined, restore); await Promise.resolve() })
    expect(closeRightSurfaces).toHaveBeenCalledTimes(1)
    await act(async () => { (container.querySelector('[data-testid="preview-close"]') as HTMLElement).click() })
    expect(restore).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="preview-content"]')).toBeNull()

    await act(async () => { openPreview?.(file, undefined, restore); await Promise.resolve() })
    await act(async () => { closePreview?.() })
    expect(restore).toHaveBeenCalledTimes(1)

    // 没给 restore 的(主线打开)点 × 也不会凭空还原什么。
    await act(async () => { openPreview?.(file); await Promise.resolve() })
    await act(async () => { (container.querySelector('[data-testid="preview-close"]') as HTMLElement).click() })
    expect(restore).toHaveBeenCalledTimes(1)
  })
  it.each(['download', 'external'])('keeps the sanitized %s failure cause', async (action) => {
    bytesMocks.attachmentBytes.mockResolvedValue(bytesOf(async () => 'readable'))
    await act(async () => { root.render(React.createElement(Probe)); await Promise.resolve() })
    await act(async () => { openPreview?.(file); await Promise.resolve() })
    const error = new Error('Attachment access denied /Users/test/private sk-synthetic-secret\nstack detail')
    if (action === 'download') bytesMocks.downloadAttachment.mockRejectedValue(error)
    else bytesMocks.openAttachmentInSystemApp.mockRejectedValue(error)
    previewToast.mockClear()
    await act(async () => { (container.querySelector(`[data-testid="preview-${action}"]`) as HTMLElement).click(); await Promise.resolve() })
    expect(previewToast).toHaveBeenCalledWith('无法下载文件', 'error', 'Attachment access denied [path] [redacted token]')
  })

})
