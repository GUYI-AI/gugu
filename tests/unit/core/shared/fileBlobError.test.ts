import { expect, it } from 'vitest'
import { fileBlob, shownFileBlob, snapshotBlob, type FileHandle } from '../../../../packages/core/src/shared/fileResolver'

// A body stream's failure reaches Response.blob() as a bare TypeError: the reader's own error (its code) must reach the caller.
const offline = () => Object.assign(new Error('Attachment cdn failed (OFFLINE): offline'), { code: 'OFFLINE' })
const failing = () => ({
  revision: { content_type: 'video/mp4' },
  async *stream() { yield new Uint8Array([1, 2, 3]); throw offline() },
  async dispose() {},
}) as unknown as FileHandle

it('keeps the reader\'s own error when a file\'s stream fails into a Blob', async () => {
  await expect(fileBlob(failing())).rejects.toMatchObject({ code: 'OFFLINE' })
  await expect(shownFileBlob(failing())).rejects.toMatchObject({ code: 'OFFLINE' })
  await expect(snapshotBlob({ size: 10, read: async () => { throw offline() }, dispose: async () => {} }, 'image/png')).rejects.toMatchObject({ code: 'OFFLINE' })
})

it('still makes the Blob, with its type, from a stream that ends', async () => {
  const blob = await fileBlob({ revision: { content_type: 'text/plain' }, async *stream() { yield new TextEncoder().encode('hi') }, async dispose() {} } as unknown as FileHandle)
  expect(blob.type).toBe('text/plain'); expect(await blob.text()).toBe('hi')
})
