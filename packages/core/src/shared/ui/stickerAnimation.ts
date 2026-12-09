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

