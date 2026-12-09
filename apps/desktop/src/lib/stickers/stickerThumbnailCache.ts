import { MAX_THUMBNAIL_BYTES, THUMB_EDGE } from './stickerLimits'
import { imagePixelSize } from '@gugu/core/shared/imagePixelSize'
import { frameMilliseconds, MOTION_MS, openFrameDecoder, sourceFrames } from './stickerMotion'

type Frame = { image: ImageBitmap; ms: number }
type Entry = { alive: boolean; refs: number; used: number; bytes: number; frames: Frame[]; pending: Promise<readonly Frame[]> }
const MAX_DECODED_BYTES = 24 * 1024 * 1024, MAX_DECODERS = 2

/** One cache per open shelf/search/account. Never decode original-sized pictures here.
 * In-flight work is shared by Blob identity, decoding is serial per asset and bounded across assets.
 * Only idle derivatives are evicted on memory pressure. Never evict a visible tile. */
export class StickerThumbnailCache {
  private entries = new Map<Blob, Entry>()
  private waiting: (() => void)[] = []
  private running = 0
  private clock = 0
  private async slot<T>(work: () => Promise<T>) {
    if (this.running >= MAX_DECODERS) await new Promise<void>(resolve => this.waiting.push(resolve))
    else this.running++
    try { return await work() } finally { const next = this.waiting.shift(); if (next) next(); else this.running-- }
  }
  private drop(blob: Blob, entry: Entry) {
    entry.alive = false; this.entries.delete(blob)
    for (const frame of entry.frames) frame.image.close()
    entry.frames = []; entry.bytes = 0
  }
  private trim() {
    let size = 0
    for (const entry of this.entries.values()) size += entry.bytes
    if (size <= MAX_DECODED_BYTES) return
    for (const [blob, entry] of [...this.entries.entries()].filter(([,e]) => !e.refs).sort((a,b) => a[1].used - b[1].used)) {
      size -= entry.bytes; this.drop(blob, entry)
      if (size <= MAX_DECODED_BYTES) return
    }
  }
  acquire(blob: Blob) {
    let entry = this.entries.get(blob)
    if (!entry) {
      // Defer one microtask, so a synchronous mount/unmount or StrictMode replay doesn't decode a stale entry.
      const created: Entry = { alive: true, refs: 0, used: 0, bytes: 0, frames: [], pending: Promise.resolve([]) }
      this.entries.set(blob, created)
      created.pending = Promise.resolve().then(() => this.slot(async () => {
        if (!created.alive || !created.refs) { if (created.alive) this.drop(blob, created); throw new Error('Not visible') }
        const bytes = new Uint8Array(await blob.arrayBuffer()), size = imagePixelSize(bytes)
        if (!size || size.width > THUMB_EDGE || size.height > THUMB_EDGE || blob.size > MAX_THUMBNAIL_BYTES) throw new Error('Invalid thumbnail')
        const count = sourceFrames(bytes, blob.type)
        const store = (image: ImageBitmap, ms: number) => {
          if (!created.alive || image.width > THUMB_EDGE || image.height > THUMB_EDGE) { image.close(); throw new Error('Thumbnail no longer available') }
          created.frames.push({ image, ms }); created.bytes += image.width * image.height * 4
        }
        if (count === 1) store(await createImageBitmap(blob), 0)
        else {
          const decoder = await openFrameDecoder(blob, bytes.buffer)
          try {
            if (decoder.tracks.selectedTrack?.frameCount !== count) throw new Error('Invalid thumbnail')
            let total = 0
            for (let i = 0; i < count; i++) {
              if (!created.alive) throw new Error('Shelf closed')
              const { image } = await decoder.decode({ frameIndex: i, completeFramesOnly: true })
              try {
                const ms = frameMilliseconds(image); total += ms
                if (total > MOTION_MS || image.displayWidth !== size.width || image.displayHeight !== size.height) throw new Error('Invalid animation')
                store(await createImageBitmap(image), ms)
              } finally { image.close() }
            }
          } finally { decoder.close() }
        }
        this.trim(); return created.frames
      })).catch(error => { if (created.alive) this.drop(blob, created); throw error })
      entry = created
    }
    entry.used = ++this.clock; entry.refs++
    const held = entry
    return { frames: held.pending, release: () => { held.refs--; this.trim() } }
  }
  dispose() { for (const [blob, entry] of this.entries) this.drop(blob, entry) }
}
