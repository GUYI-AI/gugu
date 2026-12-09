import { imagePixelSize } from '../imagePixelSize'

export const MOTION_FRAMES = 20
export class MotionError extends Error {}
const fail = (): never => { throw new MotionError('motion') }
const tag = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4))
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
    if (name === (png ? 'fcTL' : 'ANMF')) checkedFrameCount(++count)
    if (!png && name === 'VP8X' && (b[p + 8]! & 2)) animationFlag = true
    p = next
  }
  if (png ? count !== declared : Boolean(count) !== animationFlag) return fail()
  return count || 1
}

/** Check lengths and the declared frame count before opening a decoder or allocating frame surfaces. */
export function sourceFrames(b: Uint8Array, type: string): number {
  if (type === 'image/gif') return gifFrameCount(b)
  if (type === 'image/png' || type === 'image/webp') return containerFrameCount(b, type === 'image/png')
  return 1
}



/** A saved shelf's canonical animated WebP: full-size independent frames, no metadata.
 * Return a still WebP of the first frame so the scaler never needs an animation decoder.
 */
export function stickerWebpFirstFrame(b: Uint8Array, width: number, height: number): Uint8Array {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const u24 = (p: number) => b[p]! + (b[p + 1]! << 8) + (b[p + 2]! << 16)
  const chunk = (p: number, limit: number) => {
    if (p + 8 > limit) return fail()
    const n = v.getUint32(p + 4, true), end = p + 8 + n + n % 2
    if (end > limit || (n % 2 && b[end - 1] !== 0)) return fail()
    return { n, end }
  }
  if (b.length < 44 || b.length > 262144 || width > 512 || height > 512 ||
      tag(b, 0) !== 'RIFF' || v.getUint32(4, true) !== b.length - 8 ||
      tag(b, 8) !== 'WEBP' || tag(b, 12) !== 'VP8X' || v.getUint32(16, true) !== 10 ||
      (b[20] !== 2 && b[20] !== 18) || u24(21) !== 0 ||
      u24(24) + 1 !== width || u24(27) + 1 !== height ||
      tag(b, 30) !== 'ANIM' || v.getUint32(34, true) !== 6 ||
      b.subarray(38, 44).some(x => x !== 0)) return fail()
  let first: Uint8Array | undefined, frames = 0, duration = 0, hasAlpha = false
  for (let p = 44; p < b.length;) {
    const { n, end } = chunk(p, b.length)
    if (tag(b, p) !== 'ANMF' || n < 26 || n % 2 || ++frames > MOTION_FRAMES ||
        u24(p + 8) !== 0 || u24(p + 11) !== 0 || u24(p + 14) + 1 !== width ||
        u24(p + 17) + 1 !== height || b[p + 23] !== 2) return fail()
    const ms = u24(p + 20)
    duration += ms
    if (ms < 50 || duration > 2000) return fail()
    let pixels = p + 24
    const alpha = tag(b, pixels) === 'ALPH'
    if (alpha) {
      const a = chunk(pixels, end), flags = b[pixels + 8]!
      if (a.n < 2 || (flags & 0xc0) || ((flags >> 4) & 3) > 1 || (flags & 3) > 1 ||
          ((flags & 3) === 0 && a.n !== 1 + width * height)) return fail()
      pixels = a.end
      hasAlpha = true
    }
    const data = chunk(pixels, end), key = tag(b, pixels)
    if (data.end !== end || (alpha && key !== 'VP8 ')) return fail()
    if (key === 'VP8 ') {
      if (data.n <= 10) return fail()
      const frame = u24(pixels + 8)
      if ((frame & 17) !== 16 || ((frame >> 1) & 7) > 3 || (frame >> 5) < 1 || (frame >> 5) > data.n - 10 ||
          v.getUint16(pixels + 14, true) !== width || v.getUint16(pixels + 16, true) !== height) return fail()
    } else if (key === 'VP8L') {
      if (data.n <= 5) return fail()
      hasAlpha ||= Boolean(b[pixels + 12]! & 16)
    } else return fail()
    const still = new Uint8Array(12 + end - pixels)
    still.set(b.subarray(0, 12)); still.set(b.subarray(pixels, end), 12)
    new DataView(still.buffer).setUint32(4, still.length - 8, true)
    const dimensions = imagePixelSize(still)
    if (dimensions?.width !== width || dimensions.height !== height) return fail()
    if (!first) {
      if (alpha) {
        first = new Uint8Array(30 + end - (p + 24))
        first.set(b.subarray(0, 30)); first[20] = 16
        first.set(b.subarray(p + 24, end), 30)
        new DataView(first.buffer).setUint32(4, first.length - 8, true)
      } else first = still
    }
    p = end
  }
  if (!first || frames < 2 || hasAlpha !== Boolean(b[20]! & 16)) return fail()
  return first
}
