import { sha256 } from '@noble/hashes/sha2.js'
import type { StateAddress } from 'libsodium-wrappers'
import { FILE_CHUNK_BYTES, FileIntegrityError, requireFileRevision, type FileBytes, type FileRevision } from './fileRevision'

// Versioned framing, not a cipher: libsodium supplies the nonce, authentication and stream state.
const MAGIC = new TextEncoder().encode('GGFILE01')
const HEADER_BYTES = 24
const AUTH_BYTES = 17
const FILE_FRAME_BYTES = 256 * 1024
export interface FileSink {
  /** Private staging only; commit atomically publishes the authenticated result. */
  write(bytes: Uint8Array): Promise<void>
  commit(): Promise<FileBytes>
  abort(): Promise<void>
  /** The staged bytes are this complete, already verified file (`FileChunkCache.take`): made this sink's own, then `commit`. */
  adopt?(path: string): Promise<void>
}
type NodeCrypto = { createHash(algorithm: 'sha256'): { update(data: Uint8Array): unknown; digest(): Uint8Array } }
// @@@native-file-sha256 - every whole-file digest goes through here. Where Node's crypto is present (Electron main,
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
  const subtle = globalThis.crypto?.subtle
  if (!nodeCrypto && subtle && blob.size <= ONE_SHOT_DIGEST_BYTES) return hex(new Uint8Array(await subtle.digest('SHA-256', await blob.arrayBuffer())))
  const hash = fileSha256.create()
  try {
    const reader = blob.stream().getReader()
    for (;;) { const chunk = await reader.read(); if (chunk.done) break; hash.update(chunk.value) }
    return hex(hash.digest())
  } finally { hash.destroy() }
}
const loadSodium = async () => {
  const { default: sodium } = await import('libsodium-wrappers')
  await sodium.ready
  return sodium
}
export async function createFileKey(): Promise<Uint8Array> {
  return (await loadSodium()).crypto_secretstream_xchacha20poly1305_keygen()
}
export function ciphertextSize(size: number): number {
  const total = MAGIC.length + HEADER_BYTES + size + Math.max(1, Math.ceil(size / FILE_FRAME_BYTES)) * AUTH_BYTES
  if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(total)) throw new Error('Invalid file size')
  return total
}
/** All authenticated frames bind to the immutable revision, including its expected plaintext digest. */
function associatedData(revision: FileRevision): Uint8Array {
  requireFileRevision(revision)
  if (revision.sha256 === null || !revision.item_id || !Number.isSafeInteger(revision.version)) throw new Error('Missing immutable file revision')
  return new TextEncoder().encode(JSON.stringify(['GGFILE01', revision.item_id, revision.version, revision.sha256, revision.size_bytes]))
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

function decryptFrame(
  sodium: Awaited<ReturnType<typeof loadSodium>>,
  state: StateAddress,
  cipher: Uint8Array,
  aad: Uint8Array,
  tag: number,
  length: number,
): Uint8Array {
  const pulled = sodium.crypto_secretstream_xchacha20poly1305_pull(state, cipher, aad)
  if (!pulled || pulled.tag !== tag || pulled.message.byteLength !== length) throw new Error('File authentication failed')
  return pulled.message
}

/** Plaintext/ciphertext are bounded reads; neither a whole file nor secret stream state crosses IPC. */
export async function transformFile(input: {
  direction: 'encrypt' | 'decrypt'; revision: FileRevision; source: FileBytes; sink: FileSink
  key: Uint8Array; ciphertextSha256?: string; signal?: AbortSignal
}): Promise<{ file: FileBytes; ciphertextSha256: string }> {
  const { revision, source, sink, signal } = input
  const plainHash = fileSha256.create(), cipherHash = fileSha256.create()
  let sodium: Awaited<ReturnType<typeof loadSodium>> | undefined
  let state: StateAddress | undefined
  try {
    const aad = associatedData(revision)
    sodium = await loadSodium()
    if (sodium.crypto_secretstream_xchacha20poly1305_HEADERBYTES !== HEADER_BYTES ||
      sodium.crypto_secretstream_xchacha20poly1305_ABYTES !== AUTH_BYTES) throw new Error('Unsupported secretstream format')
    if (source.size !== (input.direction === 'encrypt' ? revision.size_bytes : ciphertextSize(revision.size_bytes))) throw new Error('File stream size mismatch')
    signal?.throwIfAborted()
    let header: Uint8Array
    if (input.direction === 'encrypt') {
      const initialized = sodium.crypto_secretstream_xchacha20poly1305_init_push(input.key)
      state = initialized.state
      header = new Uint8Array(MAGIC.length + HEADER_BYTES)
      header.set(MAGIC); header.set(initialized.header, MAGIC.length)
      await sink.write(header)
    } else {
      header = await exact(source, 0, MAGIC.length + HEADER_BYTES)
      if (!MAGIC.every((byte, index) => header[index] === byte)) throw new Error('Unknown encrypted file format')
      state = sodium.crypto_secretstream_xchacha20poly1305_init_pull(header.subarray(MAGIC.length), input.key)
    }
    cipherHash.update(header)
    const frames = Math.max(1, Math.ceil(revision.size_bytes / FILE_FRAME_BYTES))
    for (let frame = 0, encryptedOffset = header.length; frame < frames; frame++) {
      signal?.throwIfAborted()
      const offset = frame * FILE_FRAME_BYTES, length = Math.min(FILE_FRAME_BYTES, revision.size_bytes - offset)
      const tag = frame === frames - 1 ? sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL : sodium.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE
      let plain: Uint8Array, cipher: Uint8Array
      if (input.direction === 'encrypt') {
        plain = await exact(source, offset, length)
        cipher = sodium.crypto_secretstream_xchacha20poly1305_push(state, plain, aad, tag)
        await sink.write(cipher)
      } else {
        cipher = await exact(source, encryptedOffset, length + AUTH_BYTES)
        plain = decryptFrame(sodium, state, cipher, aad, tag, length)
        await sink.write(plain)
      }
      plainHash.update(plain); cipherHash.update(cipher)
      encryptedOffset += cipher.length
    }
    signal?.throwIfAborted()
    const digest = hex(cipherHash.digest())
    if (hex(plainHash.digest()) !== revision.sha256 || input.ciphertextSha256 && digest !== input.ciphertextSha256) throw new FileIntegrityError()
    return { file: await sink.commit(), ciphertextSha256: digest }
  } catch (error) {
    await sink.abort()
    throw error
  } finally {
    plainHash.destroy(); cipherHash.destroy()
    // Pinned 0.8.4 returns a malloc-owned numeric state; its push/pull wrappers do not release it.
    if (state !== undefined) (sodium as unknown as { libsodium: { _free(address: number): void } }).libsodium._free(state as unknown as number)
  }
}
