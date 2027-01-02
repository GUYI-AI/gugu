import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createAttachmentUploadHost } from '../../apps/desktop/electron/attachmentUploadHost'
import { createNativeFileHost } from '../../apps/desktop/electron/nativeFileHost'
import { FileReadRevokedError, MissingFileObjectError, fileReadError, type FileBytes, type FileContext, type FileReadFailure, type FileRevision } from '@gugu/core/shared/fileResolver'

const bytes = new Uint8Array([0, 255, 7])
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const commitment = { size_bytes: bytes.length, sha256: sha(bytes), content_type: 'application/octet-stream' }
const revision: FileRevision = { ...commitment, source: 'local', item_id: 'item', chat_id: 'group', file_name: 'file.bin', relative_path: 'file.bin', host_account_id: 'owner', host_device_id: 'device', host_project_id: 'project' }
const context = { ref: { item_id: 'item' }, actor: { accountId: 'owner', actorId: 'owner' } }
const released = vi.fn()
const serve = vi.fn(async (sha256: string, _contentType: string, _file: Pick<FileBytes, 'size' | 'read'>) => ({ url: `gugu-preview://served/${sha256}`, release: released }))
async function fixture() {
  let owner: string | null = 'owner'
  const file: FileBytes = { size: bytes.length, read: vi.fn(async (offset, length) => bytes.slice(offset, offset + length)), dispose: vi.fn(async () => {}) }
  const local = vi.fn(async () => ({ revision, open: async () => file }))
  const ssh = vi.fn(async () => file)
  const publish = vi.fn(async (_chat: string, _file: unknown, _actor: string, _message?: unknown): Promise<unknown> => ({ id: 'item', version: 1 }))
  const publication = vi.fn(async () => true)
  const host = createNativeFileHost({ publish, publication, owner: async () => owner, alive: () => true, local, ssh, serve })
  return { host, publish, publication, local, ssh, file, account: (value: string | null) => { owner = value } }
}

describe('native file capabilities are scoped and never expose incomplete originals', () => {
  it.each(['cancel', 'close', 'account'])('scopes folder upload cancellation to the originating window (%s)', async action => {
    const { local, ssh } = await fixture()
    const attachments = createAttachmentUploadHost({ account: async () => null, progress: vi.fn(), warn: vi.fn() })
    const entered = Promise.withResolvers<AbortSignal>()
    const upload = vi.spyOn(attachments, 'place').mockImplementation(async (_request, signal) => {
      entered.resolve(signal)
      return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    })
    const host = createNativeFileHost({ owner: async () => 'owner', alive: () => true, local, ssh, serve, attachments })
    const request = { owner: 'owner', id: 'upload', chatId: 'room', file: { path: '', name: 'a.bin', size: 3, data: bytes.buffer, contentType: 'application/octet-stream' } }
    await expect(host.place(1, { ...request, owner: 'other' }, vi.fn())).rejects.toThrow('account or window changed')
    expect(upload).not.toHaveBeenCalled()
    const pending = host.place(1, request, vi.fn())
    const signal = await entered.promise
    host.cancelPlacement(2, request.id)
    expect(signal.aborted).toBe(false)
    const rejected = expect(pending).rejects.toMatchObject(action === 'cancel' ? { name: 'AbortError' } : { message: 'File reader account or window changed' })
    if (action === 'close') await host.drop(1)
    else if (action === 'account') await host.ownerChanged('other')
    else host.cancelPlacement(1, request.id)
    await rejected
  })

  it('publishes as the authenticated owner and refuses a lost account or closed window', async () => {
    const f = await fixture(), request = { chatId: 'group', file: { name: 'file.bin', path: join(tmpdir(), 'file.bin'), size: 3, contentType: 'application/octet-stream' } }
    await expect(f.host.publish(1, request)).resolves.toEqual({ id: 'item', version: 1 })
    expect(f.publish).toHaveBeenCalledWith('group', request.file, 'owner', undefined)
    f.account(null)
    await expect(f.host.publish(1, request)).rejects.toThrow('unavailable')
    expect(f.publish).toHaveBeenCalledOnce()
    f.account('owner')
    let finish!: (value: unknown) => void, entered!: () => void
    const started = new Promise<void>(done => { entered = done })
    f.publish.mockImplementationOnce(() => { entered(); return new Promise(done => { finish = done }) })
    const pending = f.host.publish(1, request); await started; await f.host.drop(1); finish({ id: 'item', version: 1 })
    await expect(pending).rejects.toThrow('account or window changed')
  })
  // This machine's bytes (of a sha, or a file it holds) are served at an address, never in IPC frames; dispose takes it down.
  it('serves this machine\'s bytes at an address, and nothing it does not hold', async () => {
    const stored = vi.fn(async (sha256: string): Promise<FileBytes | null> => sha256 === 'a'.repeat(64) ? { size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length), dispose: async () => {} } : null)
    const host = createNativeFileHost({ owner: async () => 'owner', alive: () => true, local: vi.fn(), ssh: vi.fn(), stored, serve })
    const ref = { ref: { attachment_id: 'a'.repeat(64) }, actor: context.actor }
    expect(await host.read(1, ref, { op: 'stored', sha256: 'b'.repeat(64) })).toBeNull()
    const opened = await host.read(1, ref, { op: 'stored', sha256: 'a'.repeat(64), contentType: 'video/mp4' }) as { id: string; size: number; url: string }
    expect(opened).toMatchObject({ size: bytes.length, url: `gugu-preview://served/${'a'.repeat(64)}` })
    const served = serve.mock.calls.at(-1)!
    expect(served[1]).toBe('video/mp4')
    expect(await served[2].read(0, 3)).toEqual(bytes)
    await expect(host.read(1, ref, { op: 'read', id: opened.id, offset: 0, length: 3 })).rejects.toThrow('read at its address')
    released.mockClear()
    await host.read(1, ref, { op: 'dispose', id: opened.id })
    expect(released).toHaveBeenCalledOnce()
    const f = await fixture()
    const held = await f.host.read(1, context, { op: 'open', revision }) as { url: string }
    expect(held.url).toBe(`gugu-preview://served/${revision.sha256}`)
  })
  it('plans a send by this device\'s own setting, asked afresh each time, without publishing a file or reading any bytes', async () => {
    const f = await fixture()
    await expect(f.host.publish(1, { chatId: 'group' })).resolves.toBe(true)
    f.publication.mockResolvedValueOnce(false)
    await expect(f.host.publish(1, { chatId: 'other-group' })).resolves.toBe(false)
    expect(f.publication).toHaveBeenCalledTimes(2)
    expect(f.publish).not.toHaveBeenCalled(); expect(f.file.read).not.toHaveBeenCalled()
  })
  it('hands back a null publication: the device uploads what it sends, and the window sends it the ordinary way', async () => {
    const f = await fixture(), request = { chatId: 'group', file: { name: 'file.bin', path: join(tmpdir(), 'file.bin'), size: 3, contentType: 'application/octet-stream' } }
    f.publish.mockResolvedValueOnce(null)
    await expect(f.host.publish(1, request)).resolves.toBeNull()
  })
  it('keeps handles across a same-account token refresh and revokes them across an account ABA switch', async () => {
    const f = await fixture()
    await f.host.ownerChanged('owner')
    const { id } = await f.host.read(1, context, { op: 'ssh', revision }) as { id: string }
    await f.host.ownerChanged('owner')
    expect(await f.host.read(1, context, { op: 'read', id, offset: 0, length: bytes.length })).toEqual(bytes)
    await f.host.ownerChanged('other-owner')
    await f.host.ownerChanged('owner')
    await expect(f.host.read(1, context, { op: 'read', id, offset: 0, length: bytes.length })).rejects.toThrow('unavailable')
  })

  it('forwards known, refused and sent files with the original item and actor', async () => {
    const known = vi.fn(async () => revision)
    const refused = vi.fn(async () => {})
    const sent = vi.fn(async () => {})
    const files = createNativeFileHost({
      owner: async () => 'owner', alive: () => true, local: vi.fn(), ssh: vi.fn(),
      serve, records: { known, refused, sent },
    })
    const item = { ...context, ref: { item_id: 'item' } }
    expect(await files.read(1, item, { op: 'known' })).toBe(revision)
    expect(known).toHaveBeenCalledWith('item')
    expect(await files.read(1, item, { op: 'refused' })).toBeNull()
    expect(refused).toHaveBeenCalledWith('item')
    expect(await files.read(1, item, { op: 'sent', revision })).toBeNull()
    expect(sent).toHaveBeenCalledWith(revision, item.actor)
    await files.read(1, { ...context, ref: { attachment_id: 'fixture-attachment' } }, { op: 'refused' })
    expect(refused).toHaveBeenCalledTimes(1)
  })

  it('refuses another renderer, account or actor without consuming the rightful file capability', async () => {
    const f = await fixture()
    const opened = await f.host.read(1, context, { op: 'ssh', revision }) as { id: string }
    await expect(f.host.read(2, context, { op: 'read', id: opened.id, offset: 0, length: 1 })).rejects.toThrow('unavailable')
    await expect(f.host.read(1, { ...context, actor: { accountId: 'owner', actorId: 'other-agent' } }, { op: 'read', id: opened.id, offset: 0, length: 1 })).rejects.toThrow('another reader')
    f.account('other-owner')
    await expect(f.host.read(1, { ...context, actor: { accountId: 'other-owner', actorId: 'other-owner' } }, { op: 'read', id: opened.id, offset: 0, length: 1 })).rejects.toThrow('account or window changed')
    f.account('owner')
    expect(await f.host.read(1, context, { op: 'read', id: opened.id, offset: 0, length: 3 })).toEqual(bytes)
    await expect(f.host.read(1, context, { op: 'read', id: opened.id, offset: -1, length: 1 })).rejects.toThrow('Invalid file range')
    await f.host.read(1, context, { op: 'dispose', id: opened.id })
    expect(f.file.dispose).toHaveBeenCalledOnce()
  })

  it('a metadata probe never reads bytes, and closing a window during a probe cannot resurrect a handle', async () => {
    const f = await fixture()
    expect(await f.host.read(1, context, { op: 'local' })).toEqual(revision)
    expect(f.file.read).not.toHaveBeenCalled()
    let resolve!: (value: { revision: FileRevision; open(): Promise<FileBytes> }) => void, entered!: () => void
    const probing = new Promise<void>(done => { entered = done })
    f.local.mockImplementationOnce(() => { entered(); return new Promise(done => { resolve = done }) })
    const waiting = f.host.read(1, context, { op: 'open', revision })
    // Synchronize on the actual dependency call, not a wall-clock delay.
    await probing
    expect(f.local).toHaveBeenCalledTimes(2)
    await f.host.drop(1)
    resolve({ revision, open: async () => f.file })
    await expect(waiting).rejects.toThrow('account or window changed')
    expect(f.file.read).not.toHaveBeenCalled()
  })

  it('dropping a scope disposes only its own snapshots', async () => {
    const f = await fixture()
    await f.host.read(1, context, { op: 'open', revision })
    const other = await f.host.read(2, context, { op: 'ssh', revision }) as { id: string }
    await f.host.drop(1)
    expect(f.file.dispose).toHaveBeenCalledOnce()
    expect(await f.host.read(2, context, { op: 'read', id: other.id, offset: 0, length: bytes.length })).toEqual(bytes)
  })
})

describe('the desktop renderer\'s cloud reads run in main', () => {
  const cloudRevision: FileRevision = { ...commitment, source: 'managed-object', item_id: 'item', chat_id: 'group', file_name: 'file.bin' }
  const host = (cloud: NonNullable<Parameters<typeof createNativeFileHost>[0]['cloud']>) => createNativeFileHost({ owner: async () => 'owner', alive: () => true, local: vi.fn(), ssh: vi.fn(), serve, cloud })
  it('hands the renderer the verified snapshot at its address, and the acknowledgement\'s refusal as itself', async () => {
    let refuse!: (error: Error) => void
    const acknowledged = new Promise<void>((_, reject) => { refuse = reject }); acknowledged.catch(() => undefined)
    const file: FileBytes = { size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length), dispose: vi.fn(async () => {}), acknowledged }
    const read = vi.fn(async (_revision: FileRevision, _context: FileContext) => file)
    const files = host({ read, preview: vi.fn(), expiredPreview: vi.fn(), download: vi.fn(), openWith: vi.fn() })
    const opened = await files.read(1, context, { op: 'cloud', read: 'r1', revision: cloudRevision }) as { id: string; size: number; url: string; ack?: true }
    expect(opened).toMatchObject({ size: bytes.length, url: `gugu-preview://served/${commitment.sha256}`, ack: true })
    expect(read.mock.calls[0]![1].actor).toEqual(context.actor)
    const ack = files.read(1, context, { op: 'ack', id: opened.id }) as Promise<{ failed?: FileReadFailure } | null>
    refuse(new FileReadRevokedError('gone'))
    const failure = (await ack)!.failed!
    expect(fileReadError(failure)).toBeInstanceOf(FileReadRevokedError)
    expect((fileReadError(failure) as FileReadRevokedError).reason).toBe('gone')
    await files.read(1, context, { op: 'dispose', id: opened.id })
    expect(file.dispose).toHaveBeenCalledOnce()
  })
  it('returns cloud preview URLs and bytes in their original forms', async () => {
    const signed = { url: 'https://fixture.invalid/preview', expiresAt: 2_000 }
    const preview = vi.fn(async (): Promise<Uint8Array | typeof signed> => signed)
    preview.mockResolvedValueOnce(bytes)
    const expiredPreview = vi.fn(async () => bytes)
    const files = host({ read: vi.fn(), preview, expiredPreview, download: vi.fn(), openWith: vi.fn() })
    expect(await files.read(1, context, { op: 'cloud-preview', read: 'preview-bytes', revision: cloudRevision }))
      .toEqual({ bytes })
    expect(await files.read(1, context, { op: 'cloud-preview', read: 'preview-url', revision: cloudRevision }))
      .toBe(signed)
    expect(await files.read(1, context, { op: 'cloud-expired-preview', read: 'preview-expired', preview: commitment }))
      .toEqual({ bytes })
    expect(expiredPreview).toHaveBeenCalledWith(commitment, expect.objectContaining({
      ref: context.ref, actor: context.actor, signal: expect.any(AbortSignal),
    }))
  })

  it('lets go of this machine\'s bytes when their address cannot be made', async () => {
    const dispose = vi.fn(async () => {})
    const stored = async (): Promise<FileBytes> => ({ size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length), dispose })
    const files = createNativeFileHost({ owner: async () => 'owner', alive: () => true, local: vi.fn(), ssh: vi.fn(), stored,
      serve: async () => { throw new Error('no address') } })
    await expect(files.read(1, { ref: { attachment_id: 'a'.repeat(64) }, actor: context.actor }, { op: 'stored', sha256: 'a'.repeat(64) })).rejects.toThrow('no address')
    expect(dispose).toHaveBeenCalledOnce()
  })
  it('says a failed read as what it was, and a cancelled read stops main\'s', async () => {
    const files = host({ read: async () => { throw Object.assign(new MissingFileObjectError()) }, preview: vi.fn(), expiredPreview: vi.fn(), download: vi.fn(), openWith: vi.fn() })
    const missing = await files.read(1, context, { op: 'cloud', read: 'r2', revision: cloudRevision }) as { failed: FileReadFailure }
    expect(fileReadError(missing.failed)).toBeInstanceOf(MissingFileObjectError)
    const refused = await host({ read: async () => { throw Object.assign(new Error('attachments/file-download: forbidden'), { status: 403, code: 'forbidden' }) }, preview: vi.fn(), expiredPreview: vi.fn(), download: vi.fn(), openWith: vi.fn() })
      .read(1, context, { op: 'cloud', read: 'r3', revision: cloudRevision }) as { failed: FileReadFailure }
    expect(fileReadError(refused.failed)).toMatchObject({ message: 'attachments/file-download: forbidden', status: 403, code: 'forbidden' })
    let seen!: AbortSignal
    const stalled = host({ read: (_revision, reading) => new Promise((_, reject) => { seen = reading.signal!; seen.addEventListener('abort', () => reject(seen.reason)) }), preview: vi.fn(), expiredPreview: vi.fn(), download: vi.fn(), openWith: vi.fn() })
    const pending = stalled.read(1, context, { op: 'cloud', read: 'r4', revision: cloudRevision }) as Promise<{ failed: FileReadFailure }>
    await vi.waitFor(() => expect(seen).toBeDefined())
    await stalled.read(2, context, { op: 'cancel', read: 'r4' }) // another window's cancel is not this read's
    expect(seen.aborted).toBe(false)
    await stalled.read(1, context, { op: 'cancel', read: 'r4' })
    expect((await pending).failed.message).toBe('File read cancelled')
  })
  it('saves a download through main, and says a failed one as what it was', async () => {
    const download = vi.fn(async (_scope: number, _context: FileContext, name: string, _known: { bytes: FileBytes; sha256: string } | null) => name === 'gone.bin' ? { status: 'gone' } : { saved: name !== 'cancel.bin' })
    const stored = vi.fn(async (sha256: string): Promise<FileBytes | null> => sha256 === 'a'.repeat(64) ? { size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length), dispose: async () => {} } : null)
    const files = createNativeFileHost({ owner: async () => 'owner', alive: () => true, local: vi.fn(), ssh: vi.fn(), serve, stored, cloud: { read: vi.fn(), preview: vi.fn(), expiredPreview: vi.fn(), download, openWith: vi.fn() } })
    expect(await files.read(1, context, { op: 'download', read: 'd1', name: 'file.bin' })).toEqual({ saved: true })
    expect(download.mock.calls[0]!.slice(0, 1)).toEqual([1])
    expect(download.mock.calls[0]![1].actor).toEqual(context.actor)
    expect(download.mock.calls[0]![3]).toBeNull()
    // A version the window already knows is handed over as this machine's bytes, when it holds them.
    await files.read(1, context, { op: 'download', read: 'd1a', name: 'file.bin', sha256: 'a'.repeat(64) })
    expect(await download.mock.calls[1]![3]!.bytes.read(0, bytes.length)).toEqual(bytes)
    expect(download.mock.calls[1]![3]!.sha256).toBe('a'.repeat(64))
    await files.read(1, context, { op: 'download', read: 'd1b', name: 'file.bin', sha256: 'b'.repeat(64) })
    expect(download.mock.calls[2]![3]).toBeNull()
    expect(await files.read(1, context, { op: 'download', read: 'd2', name: 'cancel.bin' })).toEqual({ saved: false })
    expect(await files.read(1, context, { op: 'download', read: 'd3', name: 'gone.bin' })).toEqual({ status: 'gone' })
    download.mockRejectedValueOnce(new MissingFileObjectError())
    expect(fileReadError((await files.read(1, context, { op: 'download', read: 'd4', name: 'file.bin' }) as { failed: FileReadFailure }).failed)).toBeInstanceOf(MissingFileObjectError)
    await expect(files.read(1, context, { op: 'download', read: 'd5' })).rejects.toThrow('A download needs its file name')
  })
  it('opens a file in its system app through main, from this machine\'s bytes when it holds them', async () => {
    const openWith = vi.fn(async (_context: FileContext, name: string, _known: { bytes: FileBytes; sha256: string } | null, _folder?: string) => name === 'gone.bin' ? { status: 'gone' } : { saved: true })
    const stored = vi.fn(async (sha256: string): Promise<FileBytes | null> => sha256 === 'a'.repeat(64) ? { size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length), dispose: async () => {} } : null)
    const files = createNativeFileHost({ owner: async () => 'owner', alive: () => true, local: vi.fn(), ssh: vi.fn(), serve, stored, cloud: { read: vi.fn(), preview: vi.fn(), expiredPreview: vi.fn(), download: vi.fn(), openWith } })
    expect(await files.read(1, context, { op: 'open-with', read: 'o1', name: 'file.bin', sha256: 'a'.repeat(64), folder: 'Team' })).toEqual({ saved: true })
    expect(openWith.mock.calls[0]![0].actor).toEqual(context.actor)
    expect(await openWith.mock.calls[0]![2]!.bytes.read(0, bytes.length)).toEqual(bytes)
    expect(openWith.mock.calls[0]![2]!.sha256).toBe('a'.repeat(64))
    expect(openWith.mock.calls[0]![3]).toBe('Team')
    expect(await files.read(1, context, { op: 'open-with', read: 'o2', name: 'gone.bin' })).toEqual({ status: 'gone' })
    expect(openWith.mock.calls[1]![2]).toBeNull()
    await expect(files.read(1, context, { op: 'open-with', read: 'o3' })).rejects.toThrow('A download needs its file name')
  })
  it('stops a save still running when its window goes away', async () => {
    let seen!: AbortSignal
    const download = (_scope: number, saving: FileContext) => new Promise<{ saved: boolean }>((_, reject) => { seen = saving.signal!; seen.addEventListener('abort', () => reject(seen.reason)) })
    const files = host({ read: vi.fn(), preview: vi.fn(), expiredPreview: vi.fn(), download, openWith: vi.fn() })
    const pending = files.read(1, context, { op: 'download', read: 'd6', name: 'file.bin' }) as Promise<{ failed: FileReadFailure }>
    await vi.waitFor(() => expect(seen).toBeDefined())
    await files.drop(1)
    expect((await pending).failed.message).toBe('File reader account or window changed')
  })
})
