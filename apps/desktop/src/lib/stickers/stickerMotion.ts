import { THUMB_EDGE } from './stickerLimits'
/** Canonical motion derivative: bounded animated WebP, independent full-canvas frames, no metadata or audio.
 * Supported by native <img> and the picker’s scoped thumbnail decoder. Never hand the original GIF/APNG to storage. */
export const MOTION_FRAMES = 20, MOTION_MS = 2000, MOTION_PIXELS = 8 * 1024 * 1024
export class MotionError extends Error {}
export type FrameDecoder = {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null }
  decode(opts: { frameIndex: number; completeFramesOnly: true }): Promise<{ image: VideoFrame }>
  close(): void
}
type DecoderCtor = new (args: { data: ArrayBuffer; type: string; preferAnimation: true }) => FrameDecoder
const fail = (): never => { throw new MotionError('motion') }
const tag = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4))
const ascii = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0))
const le24 = (v: number) => Uint8Array.of(v, v >> 8, v >> 16)
const le32 = (v: number) => Uint8Array.of(v, v >> 8, v >> 16, v >> 24)
function join(parts: readonly Uint8Array[]) {
  const bytes = new Uint8Array(parts.reduce((n, a) => n + a.length, 0))
  let p = 0; for (const part of parts) { bytes.set(part, p); p += part.length }
  return bytes
}
const chunk = (id: string, bytes: Uint8Array) => join([ascii(id), le32(bytes.length), bytes, new Uint8Array(bytes.length % 2)])
function checkedFrameCount(n: number) {
  if (!n || n > MOTION_FRAMES) fail()
  return n
}

function gifFrameCount(b: Uint8Array): number {
  if (b.length < 14) return fail()
  let pos = 13 + (b[10]! & 128 ? 3 * (2 << (b[10]! & 7)) : 0), count = 0
  const blocks = () => {
    while (pos < b.length) {
      const n = b[pos++]!
      if (!n) return
      pos += n
    }
    fail()
  }
  while (pos < b.length) {
    const op = b[pos++]
    if (op === 0x3b) return checkedFrameCount(count)
    if (op === 0x21) { pos++; blocks(); continue }
    if (op !== 0x2c || pos + 9 > b.length) return fail()
    checkedFrameCount(++count)
    const flags = b[pos + 8]!
    pos += 9 + (flags & 128 ? 3 * (2 << (flags & 7)) : 0) + 1
    blocks()
  }
  return fail()
}
function containerFrameCount(b: Uint8Array, png: boolean): number {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let count = 0, declared = 0, animationFlag = false
  for (let p = png ? 8 : 12; p + 8 <= b.length;) {
    const name = tag(b, p + (png ? 4 : 0)), n = v.getUint32(p + (png ? 0 : 4), !png)
    const next = p + (png ? n + 12 : n + 8 + n % 2)
    if (next > b.length) return fail()
    if (png && name === 'acTL') { if (n !== 8) return fail(); declared = checkedFrameCount(v.getUint32(p + 8)) }
    if (png && name === 'fcTL' || !png && name === 'ANMF') checkedFrameCount(++count)
    if (!png && name === 'VP8X' && (b[p + 8]! & 2)) animationFlag = true
    p = next
  }
  if (png && count !== declared || !png && !!count !== animationFlag) return fail()
  return count || 1
}

/** Check lengths and the declared frame count before opening a decoder or allocating frame surfaces. */
export function sourceFrames(b: Uint8Array, type: string): number {
  if (type === 'image/gif') return gifFrameCount(b)
  if (type === 'image/png' || type === 'image/webp') return containerFrameCount(b, type === 'image/png')
  return 1
}

export async function openFrameDecoder(blob: Blob, input?: ArrayBuffer) {
  const Ctor = (globalThis as typeof globalThis & { ImageDecoder?: DecoderCtor }).ImageDecoder
  if (!Ctor) return fail()
  const decoder = new Ctor({ data: input ?? await blob.arrayBuffer(), type: blob.type, preferAnimation: true })
  try { await decoder.tracks.ready; return decoder } catch (e) { decoder.close(); throw e }
}
export function frameMilliseconds(frame: VideoFrame) {
  const duration = Math.round((frame.duration ?? 100000) / 1000)
  return Math.max(50, duration || 100)
}

type Sequence = { w: number; h: number; frames: Uint8Array[]; bytes: number; alpha: boolean }
async function add(seq: Sequence, encoded: Blob, duration: number, limit: number) {
  if (encoded.type !== 'image/webp') return fail()
  const b = new Uint8Array(await encoded.arrayBuffer()), view = new DataView(b.buffer)
  const pixels: Uint8Array[] = []
  let hasPixels = false
  for (let at = 12; at + 8 <= b.length;) {
    const name = tag(b, at), n = view.getUint32(at + 4, true), end = at + 8 + n + n % 2
    if (end > b.length) return fail()
    if (name === 'ALPH' || name === 'VP8 ' || name === 'VP8L') {
      if (name === 'ALPH' || name === 'VP8L' && n >= 5 && (b[at + 12]! & 0x10)) seq.alpha = true
      pixels.push(b.subarray(at, end))
      if (name !== 'ALPH') hasPixels = true
    }
    at = end
  }
  if (!hasPixels) return fail()
  const frame = chunk('ANMF', join([new Uint8Array(6), le24(seq.w - 1), le24(seq.h - 1), le24(duration), Uint8Array.of(2), ...pixels]))
  seq.bytes += frame.length
  if (seq.bytes + 44 > limit) return fail()
  seq.frames.push(frame)
}
function finish(seq: Sequence) {
  const payload = join([ascii('WEBP'), chunk('VP8X', join([Uint8Array.of(seq.alpha ? 0x12 : 0x02, 0, 0, 0), le24(seq.w - 1), le24(seq.h - 1)])),
    chunk('ANIM', new Uint8Array(6)), ...seq.frames])
  return new Blob([join([ascii('RIFF'), le32(payload.length), payload])], { type: 'image/webp' })
}

export async function prepareMotion(file: Blob, input: ArrayBuffer, frames: number, source: { width: number; height: number }, limits: { full: number; thumb: number }) {
  if (source.width * source.height * frames > MOTION_PIXELS) return fail()
  const { scaleBitmap } = await import('../files/imagePreview')
  const decoder = await openFrameDecoder(file, input)
  const sequence = (): Sequence => ({ w: 0, h: 0, frames: [], bytes: 0, alpha: false })
  const full = sequence(), thumb = sequence()
  let duration = 0
  try {
    if (decoder.tracks.selectedTrack?.frameCount !== frames) return fail()
    for (let i = 0; i < frames; i++) {
      const { image } = await decoder.decode({ frameIndex: i, completeFramesOnly: true })
      try {
        const ms = frameMilliseconds(image); duration += ms
        if (duration > MOTION_MS || image.displayWidth !== source.width || image.displayHeight !== source.height) return fail()
        const bitmap = await createImageBitmap(image)
        try {
          for (const [seq, size, quality, limit] of [[full, 512, 0.72, limits.full], [thumb, THUMB_EDGE, 0.58, limits.thumb]] as const) {
            const r = await scaleBitmap(bitmap, { fit: 'edge', max: size, type: 'image/webp', quality }, seq === thumb)
            seq.w = r.width; seq.h = r.height; await add(seq, r.blob, ms, limit)
          }
        } finally { bitmap.close() }
      } finally { image.close() }
    }
    return { picture: finish(full), thumbnail: finish(thumb) }
  } finally { decoder.close() }
}
