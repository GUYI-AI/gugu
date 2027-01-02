import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { xhrAttachmentUpload } from '@/lib/attachmentUploadTransport'
import { placeFolderFile } from '@/lib/files/attachmentsEndpoint'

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
vi.mock('@/lib/imagePreview', () => ({ imagePreview: vi.fn(), mediaPreview: vi.fn(), imageSize: vi.fn(async () => ({ width: 160, height: 90 })) }))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }))

const to = { chatId: 'agent-dm', owner: 'owner' }
const binary = new File([new Uint8Array([0, 255, 1])], 'shot.png', { type: 'image/png' })
const endpoint = { baseUrl: 'http://files.test', headers: {} }

beforeEach(() => {
  vi.resetAllMocks()
  io.endpoint.mockResolvedValue(endpoint)
  io.upload.mockImplementation(async (_endpoint: unknown, _bytes: unknown, _scope: unknown, place: (key: string) => Promise<unknown>,
    options: { onPlan?: (plan: { expires_at: string }) => void; onProgress?: (progress: { loaded: number; total: number }) => void }) => {
    options.onPlan?.({ expires_at: new Date(Date.now() + 120_000).toISOString() })
    options.onProgress?.({ loaded: 3, total: 3 })
    return place('staged')
  })
  io.place.mockResolvedValue({ id: 'uploaded-item', filename: 'shot.png' })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('a file sent with a session turn', () => {
  it('a device that keeps what it sends publishes it into the DM with no message; the turn links the folder file', async () => {
    vi.stubGlobal('window', { electronAPI: { invoke: io.invoke, getPathForFile: () => '' } })
    io.invoke.mockResolvedValue({ id: 'kept-item', filename: 'shot.png' })
    const onProgress = vi.fn()
    const placed = await placeFolderFile(binary, to, { onProgress })
    expect(io.invoke).toHaveBeenCalledExactlyOnceWith('files:publish', { chatId: 'agent-dm',
      file: { name: 'shot.png', path: '', size: 3, contentType: 'image/png', data: expect.any(ArrayBuffer) } })
    expect(io.invoke.mock.calls[0]![1]).not.toHaveProperty('message')
    expect(io.upload).not.toHaveBeenCalled()
    expect(onProgress).toHaveBeenCalledWith(3, 3)
    expect(placed).toEqual({ itemId: 'kept-item', name: 'shot.png' })
  })

  it('a device that uploads what it sends (the publisher answers null) uploads it and the server places it in the DM', async () => {
    let progress: (data: unknown) => void = () => {}
    const off = vi.fn(), onProgress = vi.fn()
    vi.stubGlobal('window', { electronAPI: { invoke: io.invoke, getPathForFile: () => '',
      eventOn: (_channel: string, cb: typeof progress) => { progress = cb; return off } } })
    io.invoke.mockResolvedValueOnce(null).mockImplementationOnce(async (_channel, { id }) => {
      progress({ id: 'other', loaded: 1, total: 3 })
      progress({ id, loaded: 3, total: 3 })
      return { id: 'uploaded-item', filename: 'shot.png' }
    })
    expect(await placeFolderFile(binary, to, { onProgress })).toEqual({ itemId: 'uploaded-item', name: 'shot.png' })
    expect(io.invoke).toHaveBeenLastCalledWith('attachments:place', { ...to, id: expect.any(String),
      file: { name: 'shot.png', path: '', size: 3, contentType: 'image/png', data: expect.any(ArrayBuffer) } })
    expect(onProgress).toHaveBeenCalledExactlyOnceWith(3, 3)
    expect(off).toHaveBeenCalledOnce()
    expect(io.endpoint).not.toHaveBeenCalled()
  })

  it('a desktop document bypasses local publication and uploads through main', async () => {
    vi.stubGlobal('window', { electronAPI: { invoke: io.invoke, getPathForFile: () => '' } })
    io.invoke.mockResolvedValue({ id: 'doc-item', filename: 'notes.md' })
    const placed = await placeFolderFile(new File(['# notes'], 'notes.md', { type: 'text/markdown' }), to)
    expect(io.invoke).toHaveBeenCalledExactlyOnceWith('attachments:place', expect.objectContaining(to))
    expect(placed).toMatchObject({ itemId: 'doc-item', name: 'notes.md' })
    expect(io.upload).not.toHaveBeenCalled()
  })

  it('aborting a desktop upload cancels the same transfer and never falls back to XHR', async () => {
    const controller = new AbortController()
    vi.stubGlobal('window', { electronAPI: { invoke: io.invoke, getPathForFile: () => '' } })
    io.invoke.mockResolvedValue(null).mockImplementationOnce(async () => null).mockImplementationOnce(async () => { controller.abort(); return { id: 'late' } })
    await expect(placeFolderFile(binary, to, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(io.invoke).toHaveBeenLastCalledWith('attachments:cancel-place', io.invoke.mock.calls[1]![1].id)
    expect(io.upload).not.toHaveBeenCalled()
  })

  it('the phone and the web upload', async () => {
    vi.stubGlobal('window', {})
    await placeFolderFile(binary, to)
    expect(io.upload).toHaveBeenCalledOnce()
    expect(io.upload.mock.calls[0]![0].upload).toBe(xhrAttachmentUpload)
  })

  it('a publisher failure is said, not turned into an upload', async () => {
    vi.stubGlobal('window', { electronAPI: { invoke: io.invoke, getPathForFile: () => '' } })
    io.invoke.mockRejectedValue(new Error('disk full'))
    await expect(placeFolderFile(binary, to)).rejects.toThrow('attachmentView.fileUnavailable')
    expect(io.upload).not.toHaveBeenCalled()
  })
})
