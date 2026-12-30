import { REMOTE_WORKSPACE_CHUNK_BYTES } from '@gugu/session-core/session-record/contract'
import { base64ToBytes } from '@shared/lib/base64'
import type { SessionFileReader } from '../sessionFileReaders'
import type { RangedVideo } from './video'

/** The most a cover may cost on the session machine's line. */
const COVER_BYTES = 8 * 1024 * 1024

/**
 * A session's video as its cover is read: the parts the decoder asks for, over the session's own chunk read. Never the
 * whole of a long one: past half the file (two chunks at least) or COVER_BYTES, the read fails and there is no cover.
 */
export async function sessionFileVideo(chunk: SessionFileReader['chunk'], path: string): Promise<RangedVideo> {
  const { size, etag } = await chunk(path, 0, 0)
  let budget = Math.min(COVER_BYTES, Math.max(2 * REMOTE_WORKSPACE_CHUNK_BYTES, size / 2))
  return {
    size,
    async read(start, end) {
      budget -= end - start
      if (budget < 0) throw new Error('A cover would take too much of this video to read')
      const bytes = new Uint8Array(end - start)
      for (let at = start; at < end;) {
        const part = await chunk(path, at, Math.min(end - at, REMOTE_WORKSPACE_CHUNK_BYTES))
        const read = base64ToBytes(part.data)
        if (part.etag !== etag || read.length === 0) throw new Error('The video changed while its cover was read')
        bytes.set(read, at - start)
        at += read.length
      }
      return bytes
    },
  }
}
