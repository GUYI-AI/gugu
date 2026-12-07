import type JSZip from 'jszip'

/**
 * Reading an untrusted zip without trusting what it declares.
 *
 * A zip entry's header carries an uncompressed size, but an attacker writes whatever they like there: a few-KB archive
 * can declare a tiny size and still inflate to gigabytes (a "zip bomb"). The only honest count is the bytes that
 * actually come out of the inflater, counted as they come and stopped the moment they pass a limit — never a whole
 * entry inflated into memory first. phoneApps / market-catalog already unpack this way; these helpers are the same
 * idiom for the places that read a chat-delivered archive directly.
 */

type ZipEntry = JSZip.JSZipObject

/** JSZip's own chunked inflater stream — present at runtime, absent from its typings (same cast market/phone use). */
interface ZipByteStream {
  on(event: 'data', listener: (chunk: Uint8Array) => void): ZipByteStream
  on(event: 'error', listener: (error: Error) => void): ZipByteStream
  on(event: 'end', listener: () => void): ZipByteStream
  resume(): ZipByteStream
  pause(): ZipByteStream
}

function inflate(entry: ZipEntry, onChunk: (chunk: Uint8Array) => string | null): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const stream = (entry as unknown as { internalStream(type: 'uint8array'): ZipByteStream }).internalStream('uint8array')
    stream
      .on('data', (chunk) => {
        const tooMuch = onChunk(chunk)
        if (tooMuch) {
          stream.pause()
          reject(new Error(tooMuch))
        }
      })
      .on('error', reject)
      .on('end', () => resolve())
      .resume()
  })
}

/** One entry's real contents, counted as they inflate and refused past `maxBytes`. */
export async function readZipEntryCapped(entry: ZipEntry, maxBytes: number, errorMessage: string): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let total = 0
  await inflate(entry, (chunk) => {
    total += chunk.byteLength
    if (total > maxBytes) return errorMessage
    chunks.push(chunk)
    return null
  })
  const out = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.byteLength
  }
  return out
}

/**
 * Refuse an archive before handing it to a reader that will inflate it itself (docx-preview, the sheet parser): inflate
 * every entry here just to count real bytes, per entry and in total, and throw past either limit. Keeps nothing.
 */
export async function assertArchiveWithinLimits(
  entries: readonly ZipEntry[],
  limits: { maxEntryBytes: number; maxTotalBytes: number },
  errorMessage: string,
): Promise<void> {
  let total = 0
  for (const entry of entries) {
    if (entry.dir) continue
    let entryBytes = 0
    await inflate(entry, (chunk) => {
      entryBytes += chunk.byteLength
      total += chunk.byteLength
      return entryBytes > limits.maxEntryBytes || total > limits.maxTotalBytes ? errorMessage : null
    })
  }
}
