/**
 * Reading a zip somebody else made (an App package, a `.guguext` sent in a chat, an Office attachment).
 *
 * What a zip says about itself is whatever its maker wrote. The sizes in its directory can be anything, and JSZip
 * compares them with the real size only after it has inflated a whole entry, so a file of a few megabytes can unpack
 * to gigabytes before any check runs. JSZip also rewrites names (`a/../b` becomes `b`), so a check that reads
 * `entry.name` never sees what the maker wrote, and two entries can end up under one name. Every untrusted read goes
 * through here: names as the archive gives them, and bytes counted as inflation produces them.
 */

/** The parts of a JSZip entry these reads use. `internalStream` is in JSZip's runtime but not in its typings. */
export interface UntrustedZipEntry {
  name: string
  unsafeOriginalName?: string
  dir: boolean
}

interface JSZipChunks {
  on(event: 'data', listener: (chunk: Uint8Array) => void): JSZipChunks
  on(event: 'error', listener: (error: Error) => void): JSZipChunks
  on(event: 'end', listener: () => void): JSZipChunks
  resume(): JSZipChunks
  pause(): JSZipChunks
}

/** The name the archive gives an entry, before JSZip cleans it up: the one a path check has to judge. */
export function originalName(entry: UntrustedZipEntry): string {
  return entry.unsafeOriginalName ?? entry.name
}

/**
 * One entry's bytes, inflated a chunk at a time. `tooMuch` sees how many bytes of this entry have come out so far;
 * when it returns a reason, inflation stops there and the promise rejects with it, so the bytes held never go more
 * than one chunk past the limit.
 */
export function inflateEntry(entry: UntrustedZipEntry, tooMuch: (bytesSoFar: number) => string | null): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let bytes = 0
  let refused = false
  return new Promise<Uint8Array>((resolve, reject) => {
    const stream = (entry as unknown as { internalStream(type: 'uint8array'): JSZipChunks }).internalStream('uint8array')
    stream
      .on('data', (chunk: Uint8Array) => {
        // `pause` stops the next block of input; what the current block already inflated still arrives, and is dropped.
        if (refused) return
        bytes += chunk.byteLength
        const refusal = tooMuch(bytes)
        if (refusal) {
          refused = true
          stream.pause()
          reject(new Error(refusal))
          return
        }
        chunks.push(chunk)
      })
      .on('error', reject)
      .on('end', () => {
        const data = new Uint8Array(bytes)
        let at = 0
        for (const chunk of chunks) {
          data.set(chunk, at)
          at += chunk.byteLength
        }
        resolve(data)
      })
      .resume()
  })
}
