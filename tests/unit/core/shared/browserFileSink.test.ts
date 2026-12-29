import { expect, it, vi } from 'vitest'
import { createBlobFileSink } from '@gugu/core/shared/fileCache'
import { blobSha256, copyVerifiedFile } from '@gugu/core/shared/fileDigest'
import {
  createFileResolver, FILE_CHUNK_BYTES, fileBlob, FileIntegrityError, FileReadRevokedError,
  shownFileBlob, snapshotBlob, type FileBytes, type FileRevision,
} from '@gugu/core/shared/fileResolver'

const ref = { message_id: 'shared' }
const actor = { accountId: 'owner', actorId: 'owner' }

async function fixture() {
  const original = new Blob(['a'.repeat(FILE_CHUNK_BYTES - 1), 'XYZ'])
  const revision: FileRevision = {
    source: 'managed-object', file_name: 'sample.txt', content_type: 'text/plain',
    size_bytes: original.size, sha256: await blobSha256(original),
  }
  const source: FileBytes = {
    size: original.size,
    read: async (at, length) => new Uint8Array(await original.slice(at, at + length).arrayBuffer()),
    dispose: async () => {},
  }
  const sink = createBlobFileSink(original.size)
  return { original, revision, source, sink }
}

it('keeps private writes immutable and supports bounded reads across chunk edges', async () => {
  const sink = createBlobFileSink(FILE_CHUNK_BYTES + 1)
  const first = new Uint8Array(FILE_CHUNK_BYTES).fill(7)
  await sink.write(first)
  first.fill(8)
  await expect(sink.commit()).rejects.toThrow('Incomplete')
  await sink.write(new Uint8Array([9]))
  const file = await sink.commit()
  expect(Array.from(await file.read(FILE_CHUNK_BYTES - 1, 2))).toEqual([7, 9])
  await expect(file.read(0, FILE_CHUNK_BYTES + 1)).rejects.toThrow('Invalid file range')
  await expect(sink.write(new Uint8Array())).rejects.toThrow()
  await file.dispose()
  await expect(file.read(0, 1)).rejects.toThrow('disposed')
  await expect(snapshotBlob(file, 'text/plain')).rejects.toThrow('disposed')
})

it('finishes an empty snapshot and refuses a second commit', async () => {
  const sink = createBlobFileSink(0)
  const file = await sink.commit()
  expect((await snapshotBlob(file, 'text/plain')).size).toBe(0)
  await expect(sink.commit()).rejects.toThrow('Incomplete')
  await file.dispose()
})

it('a mismatched digest aborts the pending Blob before it can be committed', async () => {
  const { revision, source, sink } = await fixture()
  const commit = vi.spyOn(sink, 'commit')
  await expect(copyVerifiedFile({ ...revision, sha256: '0'.repeat(64) }, source, sink)).rejects.toBeInstanceOf(FileIntegrityError)
  expect(commit).not.toHaveBeenCalled()
  await sink.abort()
  await expect(sink.commit()).rejects.toThrow('Incomplete')
})

it('cancellation between writes drops the pending snapshot', async () => {
  const { revision, source, sink } = await fixture()
  const stop = new AbortController()
  const write = sink.write
  sink.write = async bytes => { await write(bytes); stop.abort(new Error('cancelled')) }
  await expect(copyVerifiedFile(revision, source, sink, stop.signal)).rejects.toThrow('cancelled')
  await expect(sink.commit()).rejects.toThrow('Incomplete')
})

it.each([false, true])('reuses the verified Blob and respects the read acknowledgement (showFirst=%s)', async showFirst => {
  const { revision, source, sink } = await fixture()
  const verified = await copyVerifiedFile(revision, source, sink)
  const read = vi.spyOn(verified, 'read')
  const release = vi.spyOn(verified, 'dispose')
  const ack = Promise.withResolvers<void>()
  const opened = Promise.withResolvers<void>()
  const resolve = createFileResolver({
    local: async () => null, ssh: async () => null,
    metadata: async () => ({ status: 'ready', revision }),
    managed: async () => { opened.resolve(); return { ...verified, acknowledged: ack.promise } },
    requestUpload: async () => { throw new Error('unexpected upload') },
  })
  const file = await resolve(ref, actor, { showFirst: showFirst ? true : undefined })
  if (file.status !== 'ready') throw new Error('expected ready file')
  const refusal = new FileReadRevokedError('access')
  if (showFirst) {
    const shown = await shownFileBlob(file)
    expect(shown.blob.type).toBe(revision.content_type)
    expect(await blobSha256(shown.blob)).toBe(revision.sha256)
    ack.reject(refusal)
    await expect(shown.acknowledged).rejects.toBe(refusal)
  } else {
    const saved = fileBlob(file)
    await opened.promise
    ack.reject(refusal)
    await expect(saved).rejects.toBe(refusal)
  }
  expect(read).not.toHaveBeenCalled()
  expect(release).toHaveBeenCalledOnce()
})
