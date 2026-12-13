type PixelSize = { width: number; height: number }
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to))
const size = (width: number, height: number): PixelSize | null => width > 0 && height > 0 ? { width, height } : null

/** Read PNG, JPEG, GIF or WebP layout dimensions before decoding the picture. */
export function imagePixelSize(b: Uint8Array): PixelSize | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 8) === 'PNG\r\n\x1a\n' && view.getUint32(8) === 13 && ascii(b, 12, 16) === 'IHDR') {
    return size(view.getInt32(16), view.getInt32(20))
  }
  if (b.length >= 10 && /^GIF8[79]a$/.test(ascii(b, 0, 6))) return size(view.getUint16(6, true), view.getUint16(8, true))
  if (b.length >= 25 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return webpSize(b, view)
  return b.length >= 4 && view.getUint16(0) === 0xffd8 && b[2] === 0xff ? jpegSize(b, view) : null
}

function webpSize(b: Uint8Array, view: DataView): PixelSize | null {
  const bytes = view.getUint32(16, true)
  const tag = ascii(b, 12, 16)
  if (tag === 'VP8L') {
    if (bytes < 5 || b[20] !== 0x2f || (b[24]! & 0xe0) !== 0) return null
    const bits = view.getUint32(21, true)
    return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
  }
  if (bytes < 10 || b.length < 30) return null
  const le16 = (at: number) => view.getUint16(at, true)
  if (tag === 'VP8 ' && (b[20]! & 1) === 0 && ascii(b, 23, 26) === '\x9d\x01\x2a') return size(le16(26) & 0x3fff, le16(28) & 0x3fff)
  // RFC 9649 ignores VP8X reserved bits. Only the canvas fields determine size.
  const canvas = (at: number) => 1 + (le16(at) | (b[at + 2]! << 16))
  return tag === 'VP8X' ? size(canvas(24), canvas(27)) : null
}

function jpegSize(b: Uint8Array, view: DataView): PixelSize | null {
  let turned = false
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null
    const marker = b[i + 1]!
    if (marker === 0xff) { i++; continue }
    if (marker === 0xda || marker === 0xd9) return null
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue }
    const length = view.getUint16(i + 2)
    if (marker === 0xe1) {
      const orientation = exifOrientation(b, view, i + 4, i + 2 + length)
      if (orientation !== null) turned = orientation >= 5
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8) return null
      const height = view.getUint16(i + 5), width = view.getUint16(i + 7)
      return turned ? size(height, width) : size(width, height)
    }
    i += 2 + length
  }
  return null
}

function exifOrientation(b: Uint8Array, view: DataView, at: number, end: number): number | null {
  if (end > b.length || at + 14 > end || ascii(b, at, at + 6) !== 'Exif\0\0') return null
  const tiff = at + 6, order = view.getUint16(tiff), little = order === 0x4949
  const u16 = (i: number) => view.getUint16(i, little), u32 = (i: number) => view.getUint32(i, little)
  if ((!little && order !== 0x4d4d) || u16(tiff + 2) !== 42) return null
  const offset = u32(tiff + 4), start = tiff + offset
  if (offset < 8 || start + 2 > end) return null
  for (let entry = start + 2, n = u16(start); n > 0; n--, entry += 12) {
    if (entry + 12 > end) return null
    if (u16(entry) !== 0x0112) continue
    const orientation = u16(entry + 8)
    return u16(entry + 2) === 3 && u32(entry + 4) === 1 && orientation >= 1 && orientation <= 8 ? orientation : null
  }
  return null
}
