import { sha256 } from '@noble/hashes/sha2.js'
import { FILE_CHUNK_BYTES, FileIntegrityError, requireFileRevision, type FileBytes, type FileRevision } from './fileRevision.ts'

export interface FileSink {
  /** Private staging only; commit atomically publishes the authenticated result. */
  write(bytes: Uint8Array): Promise<void>
  commit(): Promise<FileBytes>
  abort(): Promise<void>
  /** The staged bytes are this complete, already verified file (`FileChunkCache.take`): made this sink's own, then `commit`. */
  adopt?(path: string): Promise<void>
}
type NodeCrypto = { createHash(algorithm: 'sha256'): { update(data: Uint8Array): unknown; digest(): Uint8Array } }
// @@@native-file-sha256 - every whole-file digest, and the prompt receipts of native-prompt.ts, go through here. Where Node's crypto is present (Electron main,
// the server) it hashes natively: a 24.6 MB file took ~550 ms in noble under Electron main, ~20 ms in node:crypto.
// Browsers have no incremental native digest, so they keep noble.
const nodeCrypto = (globalThis as { process?: { getBuiltinModule?(id: 'node:crypto'): NodeCrypto | undefined } }).process?.getBuiltinModule?.('node:crypto')
export const fileSha256 = {
  create(): { update(bytes: Uint8Array): unknown; digest(): Uint8Array; destroy(): void } {
    if (!nodeCrypto) return sha256.create()
    const hash = nodeCrypto.createHash('sha256')
    return { update: bytes => hash.update(bytes), digest: () => new Uint8Array(hash.digest()), destroy: () => {} }
  },
}
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
/**
 * A browser digests natively only in one go: a Blob up to this size is read whole and hashed by WebCrypto (10 MB: ~5 ms,
 * against ~220 ms in noble), so a kept copy checked before it is shown costs nothing visible. A larger one streams through
 * noble, never held whole in memory.
 */
const ONE_SHOT_DIGEST_BYTES = 64 * 1024 ** 2
/** A whole Blob's sha256 (hex), the fastest way this runtime has (@@@native-file-sha256). */
export async function blobSha256(blob: Blob): Promise<string> {
  const runtime: { crypto?: { subtle?: SubtleCrypto } } = globalThis
  const subtle = runtime.crypto?.subtle
  if (!nodeCrypto && subtle && blob.size <= ONE_SHOT_DIGEST_BYTES) return hex(new Uint8Array(await subtle.digest('SHA-256', await blob.arrayBuffer())))
  const hash = fileSha256.create()
  try {
    const reader = blob.stream().getReader()
    for (;;) { const chunk = await reader.read(); if (chunk.done) break; hash.update(chunk.value) }
    return hex(hash.digest())
  } finally { hash.destroy() }
}
async function exact(source: FileBytes, offset: number, length: number): Promise<Uint8Array> {
  const bytes = await source.read(offset, length)
  if (bytes.byteLength !== length) throw new Error('Truncated file stream')
  return bytes
}

/** Historical objects keep exact length and private staging; committed digests are always checked. */
export async function copyVerifiedFile(revision: FileRevision, source: FileBytes, sink: FileSink, signal?: AbortSignal): Promise<FileBytes> {
  const hash = fileSha256.create()
  try {
    requireFileRevision(revision)
    if (source.size !== revision.size_bytes) throw new Error('File stream size mismatch')
    for (let offset = 0; offset < source.size; offset += FILE_CHUNK_BYTES) {
      signal?.throwIfAborted()
      const bytes = await exact(source, offset, Math.min(FILE_CHUNK_BYTES, source.size - offset))
      hash.update(bytes)
      await sink.write(bytes)
    }
    signal?.throwIfAborted()
    const actual = hex(hash.digest())
    if (revision.sha256 !== null && actual !== revision.sha256) throw new FileIntegrityError()
    return await sink.commit()
  } catch (error) { await sink.abort(); throw error } finally { hash.destroy() }
}
