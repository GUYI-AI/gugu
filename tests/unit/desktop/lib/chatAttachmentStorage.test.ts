import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commitPreparedChatAttachment, prepareChatAttachment } from '@/lib/files/attachmentsEndpoint'

const io = vi.hoisted(() => ({
  invoke: vi.fn(),
  keeps: { value: false },
  declare: vi.fn(),
  commit: vi.fn(),
  keepSent: vi.fn(),
  begin: vi.fn(),
  hold: vi.fn(),
}))

vi.mock('@gugu/core/cloud/attachmentsApi', async (actual) => ({
  AttachmentsError: (await actual<typeof import('@gugu/core/cloud/attachmentsApi')>()).AttachmentsError,
  drawImagePreviews: vi.fn(),
  prepareDeclaredAttachment: io.declare,
  commitDeclaredAttachment: io.commit,
  placeAttachment: vi.fn(),
  withUploadedAttachment: vi.fn(),
}))
vi.mock('@/lib/attachmentServer', () => ({ attachmentsEndpoint: vi.fn() }))
vi.mock('@/lib/attachmentUploads', () => ({ beginAttachmentUpload: io.begin, holdAttachmentUpload: io.hold }))
vi.mock('@/lib/attachmentLocalCopies', () => ({ keepSentAttachment: io.keepSent }))
vi.mock('@/lib/imagePreview', () => ({ imagePreview: vi.fn(), imageSize: vi.fn() }))
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }))

const endpoint = { baseUrl: 'http://files.test', headers: {} } as never
const file = new File(['abc'], 'notes.bin', { type: 'application/octet-stream' })
const scope = { chat_id: 'chat', as: 'owner', message_id: 'message' }
const commit = { message_id: 'message', chat_id: 'chat', sender_user_id: 'owner', file_name: 'notes.bin', content_type: 'application/octet-stream', to_user_ids: [], read_only: true }
const declared = { sha256: 'ab'.repeat(32), size_bytes: 3 }

beforeEach(() => {
  vi.resetAllMocks()
  io.keeps.value = false
  // The desktop's main process: `files:publish` without a file asks this device's own setting; with one, publishes or
  // answers null when the device uploads (projectFilePublication).
  io.invoke.mockImplementation(async (channel: string, args: { file?: unknown; message?: typeof commit }) => {
    if (channel === 'attachments:prepare') return declared
    if (channel !== 'files:publish') throw new Error(`Unexpected channel ${channel}`)
    if (!args.file) return io.keeps.value
    return io.keeps.value ? { id: 'item', message: { id: args.message!.message_id, sender_user_id: args.message!.sender_user_id, chat_id: args.message!.chat_id, file_item_id: 'item' } } : null
  })
  io.commit.mockResolvedValue({ message: { id: 'message', file_item_id: 'cloud-item' }, staging_key: 'staged', plan: { status: 'stored', staging_key: 'staged' } })
  io.begin.mockResolvedValue(undefined)
  // A file made in memory (a paste): Electron knows no path for it, so its bytes are handed over.
  vi.stubGlobal('window', { electronAPI: { invoke: io.invoke, getPathForFile: () => '' } })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('a composer attachment goes where the sending device keeps what it sends', () => {
  it('a desktop that uploads hashes the file and commits it to the cloud, its plan answered by the commit', async () => {
    const prepared = await prepareChatAttachment(endpoint, file, scope)
    expect(prepared).toEqual(declared)
    expect(io.invoke).toHaveBeenCalledWith('files:publish', { chatId: 'chat' })
    await commitPreparedChatAttachment(endpoint, prepared, commit)
    expect(io.commit).toHaveBeenCalledExactlyOnceWith(endpoint, { ...commit, ...declared }, { parts: true })
  })

  it('a desktop that keeps publishes the file with its message, read_only included, and uploads nothing', async () => {
    io.keeps.value = true
    const prepared = await prepareChatAttachment(endpoint, file, scope)
    expect(prepared).toEqual({ local: file })
    expect(await commitPreparedChatAttachment(endpoint, prepared, commit)).toMatchObject({ id: 'message', file_item_id: 'item' })
    expect(io.invoke).toHaveBeenLastCalledWith('files:publish', expect.objectContaining({ chatId: 'chat', message: commit,
      file: expect.objectContaining({ name: 'notes.bin', size: 3, contentType: 'application/octet-stream' }) }))
    expect(io.invoke).not.toHaveBeenCalledWith('attachments:prepare', expect.anything())
    expect(io.commit).not.toHaveBeenCalled()
  })

  it.each([false, true])('sends a marked sticker by the existing device setting (kept=%s)', async (kept) => {
    io.keeps.value = kept
    const sticker = new File(['abc'], 'sticker.png', { type: 'image/png' })
    const marked = { ...commit, file_name: sticker.name, content_type: sticker.type, is_sticker: true }
    const sendScope = { ...scope, is_sticker: true }
    const prepared = await prepareChatAttachment(endpoint, sticker, sendScope)
    expect(prepared).toEqual(kept ? { local: sticker } : declared)
    await commitPreparedChatAttachment(endpoint, prepared, marked)
    if (kept) {
      expect(io.invoke).toHaveBeenLastCalledWith('files:publish', expect.objectContaining({ chatId: 'chat', message: marked }))
      expect(io.invoke).not.toHaveBeenCalledWith('attachments:declare', expect.anything())
      expect(io.commit).not.toHaveBeenCalled()
    } else {
      expect(io.commit).toHaveBeenCalledExactlyOnceWith(endpoint, { ...marked, ...declared }, { parts: true })
    }
  })

  it('a device switched to upload between planning and sending sends it to the cloud afresh', async () => {
    io.keeps.value = true
    const prepared = await prepareChatAttachment(endpoint, file, scope)
    io.keeps.value = false
    await commitPreparedChatAttachment(endpoint, prepared, commit)
    expect(io.invoke).toHaveBeenCalledWith('attachments:prepare', expect.objectContaining({ chatId: 'chat', messageId: 'message' }))
    expect(io.commit).toHaveBeenCalledExactlyOnceWith(endpoint, { ...commit, ...declared }, { parts: true })
  })

  it('a refusal of the declare keeps its status and code across the IPC boundary', async () => {
    io.keeps.value = false
    const invoke = io.invoke.getMockImplementation()!
    io.invoke.mockImplementation(async (channel: string, args: never) => channel === 'attachments:declare'
      ? { refused: { route: 'upload', status: 413, code: 'too_large', message: 'File exceeds configured upload size of 268435456 bytes' } }
      : invoke(channel, args))
    await expect(prepareChatAttachment(endpoint, file, { ...scope, batch: true })).rejects.toMatchObject({ route: 'upload', status: 413, code: 'too_large' })
  })

  it('a whisper carries its bytes without asking the setting', async () => {
    io.keeps.value = true
    expect(await prepareChatAttachment(endpoint, file, { ...scope, is_whisper: true })).toEqual(declared)
    expect(io.invoke).not.toHaveBeenCalledWith('files:publish', expect.anything())
  })

  it('a setting that cannot be read fails the send loudly', async () => {
    io.invoke.mockRejectedValueOnce(new Error('settings unreachable'))
    await expect(prepareChatAttachment(endpoint, file, scope)).rejects.toThrow('attachmentView.fileUnavailable')
    expect(io.invoke).not.toHaveBeenCalledWith('attachments:prepare', expect.anything())
  })

  it('the phone and the web have no publisher: they always upload', async () => {
    vi.stubGlobal('window', {})
    io.declare.mockResolvedValue(declared)
    expect(await prepareChatAttachment(endpoint, file, scope)).toEqual(declared)
    expect(io.declare).toHaveBeenCalledOnce()
    expect(io.invoke).not.toHaveBeenCalled()
  })
})
