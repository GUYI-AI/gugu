import type { FileSink } from './fileDigest'
import { requireFileRange, type FileBytes } from './fileRevision'

/** Existing caches store bounded raw chunks. They never confer file access. */
export interface FileChunkCache {
  get(key: string, index: number): Promise<Uint8Array | null>
  put(key: string, index: number, bytes: Uint8Array): Promise<void>
  clear(key: string): Promise<void>
  /**
   * A host with a filesystem keeps a key's chunks in one file, each chunk written once at its own offset. `take`: that
   * file, once it holds all `chunks`, handed over whole and out of the cache (`null` before then), for a sink to make
   * its own (`FileSink.adopt`) instead of being handed the same bytes a second time.
   */
  take?(key: string, chunks: number): Promise<string | null>
  /** A read ended and left its chunks for the next one: nothing of them stays open. */
  rest?(key: string): Promise<void>
}

/** An immutable browser snapshot. A reader may need just a range or the whole Blob. */
export function blobBytes(blob: Blob): FileBytes {
  const size = blob.size
  let body: Blob | undefined = blob
  const get = () => {
    if (!body) throw new Error('File snapshot is disposed')
    return body
  }
  return {
    size, verifiedBlob: get,
    async read(offset, length) {
      requireFileRange(size, offset, length)
      const bytes = new Uint8Array(await get().slice(offset, offset + length).arrayBuffer())
      get()
      return bytes
    },
    async dispose() { body = undefined },
  }
}

/**
 * The provider already keeps resumable chunks. Stream their ordered bytes straight into the
 * private browser Blob with backpressure. Only copyVerifiedFile can commit it after hashing.
 */
export function createBlobFileSink(size: number): FileSink {
  requireFileRange(size, 0, 0)
  const pipe = new TransformStream<Uint8Array, Uint8Array>()
  const writer = pipe.writable.getWriter()
  const body = new Response(pipe.readable).blob()
  // An aborted transfer rejects the consumer without a commit waiting for it.
  body.catch(() => undefined)
  let written = 0, closed = false
  return {
    async write(bytes) {
      requireFileRange(size, written, bytes.length)
      if (closed) throw new Error('File staging is closed')
      await writer.write(new Uint8Array(bytes))
      written += bytes.length
    },
    async commit() {
      if (closed || written !== size) throw new Error('Incomplete file staging')
      closed = true
      await writer.close()
      const blob = await body
      if (blob.size !== size) throw new Error('File snapshot size changed')
      return blobBytes(blob)
    },
    async abort() {
      if (closed) return
      closed = true
      await writer.abort()
    },
  }
}
