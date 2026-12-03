import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { placeTurnFile } from '@/lib/files/attachmentsEndpoint'

// A file a person drops on a session page goes into the agent's DM folder the way a Files upload goes into a chat's
// folder: this device's one publisher (its own file storage setting), else an upload the server places.
const io = vi.hoisted(() => ({ invoke: vi.fn(), endpoint: vi.fn(), upload: vi.fn(), place: vi.fn() }))

vi.mock('@gugu/core/cloud/attachmentsApi', () => ({
  drawImagePreviews: vi.fn(),
  withUploadedAttachment: io.upload,
  placeAttachment: io.place,
}))
vi.mock('@/lib/attachmentServer', () => ({ attachmentsEndpoint: io.endpoint }))
vi.mock('@/lib/attachmentUploads', () => ({ beginAttachmentUpload: vi.fn() }))
vi.mock('@/lib/imagePreview', () => ({ imagePreview: vi.fn(), imageSize: vi.fn(async () => ({ width: 4, height: 3 })) }))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }))

const to = { chatId: 'agent-dm', owner: 'owner' }
const binary = new File([new Uint8Array([0, 255, 1])], 'shot.png', { type: 'image/png' })
const endpoint = { baseUrl: 'http://files.test', headers: {} }

beforeEach(() => {
  vi.resetAllMocks()
  io.endpoint.mockResolvedValue(endpoint)
  io.upload.mockImplementation(async (_endpoint: unknown, _bytes: unknown, _scope: unknown, place: (key: string) => Promise<unknown>,
    options: { onProgress?: (progress: { loaded: number; total: number }) => void }) => {
    options.onProgress?.({ loaded: 3, total: 3 })
    return place('staged')
  })
  io.place.mockResolvedValue({ id: 'uploaded-item', filename: 'shot.png' })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('a file sent with a session turn', () => {
  it('a device that keeps what it sends publishes it into the DM with no message; the turn carries the lines a chat attachment is delivered with', async () => {
    vi.stubGlobal('window', { electronAPI: { invoke: io.invoke, getPathForFile: () => '' } })
    io.invoke.mockResolvedValue({ id: 'kept-item', filename: 'shot.png' })
    const onProgress = vi.fn()
    const placed = await placeTurnFile(binary, to, { onProgress })
    expect(io.invoke).toHaveBeenCalledExactlyOnceWith('files:publish', { chatId: 'agent-dm',
      file: { name: 'shot.png', path: '', size: 3, contentType: 'image/png', data: expect.any(ArrayBuffer) } })
    expect(io.invoke.mock.calls[0]![1]).not.toHaveProperty('message')
    expect(io.upload).not.toHaveBeenCalled()
    expect(onProgress).toHaveBeenCalledWith(3, 3)
    expect(placed).toMatchObject({ itemId: 'kept-item', name: 'shot.png', mimeType: 'image/png', sizeBytes: 3, imageDimensions: { width: 4, height: 3 } })
    expect(placed.promptText).toContain('[附件] shot.png (image/png)')
    expect(placed.promptText).toContain('[Folder file gugu-file://kept-item')
    expect(placed.promptText).toContain('download_file {file: "gugu-file://kept-item"}')
  })

  it('a device that uploads what it sends (the publisher answers null) uploads it and the server places it in the DM', async () => {
    vi.stubGlobal('window', { electronAPI: { invoke: io.invoke, getPathForFile: () => '' } })
    io.invoke.mockResolvedValue(null)
    const placed = await placeTurnFile(binary, to)
    expect(io.place).toHaveBeenCalledExactlyOnceWith(endpoint, { staging_key: 'staged', chat_id: 'agent-dm', file_name: 'shot.png', as_user_id: 'owner', content_type: 'image/png' })
    expect(placed.itemId).toBe('uploaded-item')
    expect(placed.promptText).toContain('download_file {file: "gugu-file://uploaded-item"}')
  })

  it('a text file never goes to the publisher: the server makes it a live document, as a Files upload does', async () => {
    vi.stubGlobal('window', { electronAPI: { invoke: io.invoke, getPathForFile: () => '' } })
    io.place.mockResolvedValue({ id: 'doc-item', filename: 'notes.md' })
    const placed = await placeTurnFile(new File(['# notes'], 'notes.md', { type: 'text/markdown' }), to)
    expect(io.invoke).not.toHaveBeenCalled()
    expect(placed).toMatchObject({ itemId: 'doc-item', name: 'notes.md' })
  })

  it('the phone and the web upload', async () => {
    vi.stubGlobal('window', {})
    await placeTurnFile(binary, to)
    expect(io.upload).toHaveBeenCalledOnce()
  })

  it('a publisher failure is said, not turned into an upload', async () => {
    vi.stubGlobal('window', { electronAPI: { invoke: io.invoke, getPathForFile: () => '' } })
    io.invoke.mockRejectedValue(new Error('disk full'))
    await expect(placeTurnFile(binary, to)).rejects.toThrow('attachmentView.fileUnavailable')
    expect(io.upload).not.toHaveBeenCalled()
  })
})
