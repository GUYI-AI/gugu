import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { placeSessionAttachment, type SessionAttachmentPlacement } from '@/lib/files/attachmentsEndpoint'
import type { TurnFileRef } from '@gugu/session-core/session-record/contract'

const io = vi.hoisted(() => ({
  publish: vi.fn(),
  endpoint: vi.fn(),
  upload: vi.fn(),
  place: vi.fn(),
  usesSsh: vi.fn(),
  push: vi.fn(),
  pushFiles: vi.fn(),
  prefetch: vi.fn(),
}))

vi.mock('@gugu/core/cloud/attachmentsApi', () => ({
  drawImagePreviews: vi.fn(),
  withUploadedAttachment: io.upload,
  placeAttachment: io.place,
}))
vi.mock('@/lib/attachmentServer', () => ({ attachmentsEndpoint: io.endpoint }))
vi.mock('@/lib/attachmentUploads', () => ({ beginAttachmentUpload: vi.fn() }))
vi.mock('@/lib/imagePreview', () => ({ imagePreview: vi.fn(), imageSize: vi.fn() }))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }))
vi.mock('@/lib/sessionAttachmentTarget', () => ({
  prefetchSessionFiles: io.prefetch,
  pushSessionFiles: io.pushFiles,
  pushSessionAttachment: io.push,
  sessionAttachmentUsesSsh: io.usesSsh,
  sessionAttachmentWorkspacePath: (id: string, name: string) => `.gugu/attachments/${id}/${name}`,
}))

const to = { chatId: 'task-chat', sessionId: 'task', owner: 'owner' }
const bytes = new File(['abc'], 'notes.txt', { type: 'text/plain' })
const prepared: TurnFileRef = {
  itemId: 'named-item', version: 1, name: bytes.name, mimeType: bytes.type,
  sizeBytes: bytes.size, path: '/tmp/notes.txt',
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('window', { electronAPI: { invoke: io.publish } })
  io.publish.mockResolvedValue({ id: prepared.itemId, version: prepared.version })
  io.usesSsh.mockReturnValue(false)
})
afterEach(() => { vi.unstubAllGlobals() })

describe('task attachment placement', () => {
  it('publishes a prepared local item once and reports its completed size', async () => {
    const placement: SessionAttachmentPlacement = {}
    const onProgress = vi.fn()
    const options = { placement }
    await expect(placeSessionAttachment(bytes, prepared, to, onProgress, options)).resolves.toBe(prepared)
    await expect(placeSessionAttachment(bytes, prepared, to, onProgress, options)).resolves.toBe(prepared)
    expect(placement.published).toBe(prepared)
    expect(io.publish).toHaveBeenCalledExactlyOnceWith('files:publish', {
      chatId: to.chatId, session: true, itemId: prepared.itemId,
      file: { name: prepared.name, path: prepared.path, size: prepared.sizeBytes, contentType: prepared.mimeType },
    })
    expect(io.prefetch).not.toHaveBeenCalled()
    expect(io.upload).not.toHaveBeenCalled()
    expect(onProgress.mock.calls).toEqual([[bytes.size, bytes.size], [bytes.size, bytes.size]])
  })

  it('rejects a native receipt that does not match the already named item', async () => {
    io.publish.mockResolvedValueOnce({ id: prepared.itemId, version: 2 })
    const placement: SessionAttachmentPlacement = {}
    await expect(placeSessionAttachment(bytes, prepared, to, undefined, { placement })).rejects.toThrow('not published as named')
    expect(placement.published).toBeUndefined()
    expect(io.prefetch).not.toHaveBeenCalled()
  })

  it('reuses a resumable SSH context after a transfer error and returns a workspace path', async () => {
    io.usesSsh.mockReturnValue(true)
    io.push.mockRejectedValueOnce(new Error('transfer interrupted')).mockResolvedValueOnce('remote path')
    const target = { ...to, deviceId: 'ssh-host' }
    const placement: SessionAttachmentPlacement = {}
    const options = { placement, resumable: true, onPhase: vi.fn() }
    const onProgress = vi.fn()
    await expect(placeSessionAttachment(bytes, prepared, target, onProgress, options)).rejects.toThrow('transfer interrupted')
    const context = placement.upload
    expect(context).toBeDefined()
    await expect(placeSessionAttachment(bytes, prepared, target, onProgress, options)).resolves.toEqual({
      ...prepared, path: undefined, workspacePath: '.gugu/attachments/named-item/notes.txt',
    })
    expect(io.publish).toHaveBeenCalledTimes(1)
    expect(io.push.mock.calls).toEqual([
      [target, prepared, bytes, context, onProgress, undefined, options.onPhase],
      [target, prepared, bytes, context, onProgress, undefined, options.onPhase],
    ])
    expect(io.push.mock.calls[1]?.[3]).toBe(context)
    expect(io.pushFiles).not.toHaveBeenCalled()
    expect(io.prefetch).not.toHaveBeenCalled()
  })

  it('prefetches a cloud placement on retry without uploading a second time', async () => {
    const endpoint = { client: 'test' }
    io.endpoint.mockResolvedValue(endpoint)
    io.place.mockResolvedValue({ id: 'uploaded-item', version: 3 })
    io.upload.mockImplementationOnce(async (_endpoint, _file, _scope, place) => place('staging-key'))
    io.prefetch.mockRejectedValueOnce(new Error('prefetch failed')).mockResolvedValueOnce(undefined)
    const placement: SessionAttachmentPlacement = {}
    await expect(placeSessionAttachment(bytes, null, to, undefined, { placement })).rejects.toThrow('prefetch failed')
    const uploaded = placement.published
    expect(uploaded).toEqual({ itemId: 'uploaded-item', version: 3, name: bytes.name, mimeType: bytes.type, sizeBytes: bytes.size })
    await expect(placeSessionAttachment(bytes, null, to, undefined, { placement })).resolves.toBe(uploaded)
    expect(io.place).toHaveBeenCalledExactlyOnceWith(endpoint, {
      staging_key: 'staging-key', chat_id: to.chatId, file_name: bytes.name, as_user_id: to.owner, content_type: bytes.type,
    })
    expect(io.upload).toHaveBeenCalledTimes(1)
    expect(io.prefetch.mock.calls).toEqual([[to, [uploaded], undefined], [to, [uploaded], undefined]])
    expect(io.publish).not.toHaveBeenCalled()
  })

  it('honors an already cancelled placement before publishing or uploading', async () => {
    const controller = new AbortController()
    const reason = new Error('cancelled')
    controller.abort(reason)
    await expect(placeSessionAttachment(bytes, prepared, to, undefined, { signal: controller.signal })).rejects.toBe(reason)
    expect(io.publish).not.toHaveBeenCalled()
    expect(io.upload).not.toHaveBeenCalled()
    expect(io.prefetch).not.toHaveBeenCalled()
  })
})
