type PixelSize = { width: number; height: number }

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to))
const u16be = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!
const u16le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8)
const u24le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16)
const u32be = (b: Uint8Array, i: number) => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0
const u32le = (b: Uint8Array, i: number) => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0
const size = (width: number, height: number): PixelSize | null => width > 0 && height > 0 ? { width, height } : null

function isPngHeader(b: Uint8Array): boolean {
  return b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 4) === 'PNG' && ascii(b, 4, 8) === '\r\n\x1a\n'
    && u32be(b, 8) === 13 && ascii(b, 12, 16) === 'IHDR'
}

function readPngSize(b: Uint8Array): PixelSize | null {
  const width = u32be(b, 16)
  const height = u32be(b, 20)
  return width <= 0x7fffffff && height <= 0x7fffffff ? size(width, height) : null
}

function isWebpHeader(b: Uint8Array): boolean {
  return b.length >= 25 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP'
}

function readWebpSize(b: Uint8Array): PixelSize | null {
  const chunk = ascii(b, 12, 16)
  const chunkBytes = u32le(b, 16)
  switch (chunk) {
    case 'VP8 ':
      if (chunkBytes < 10 || b.length < 30 || (b[20]! & 1) !== 0 || ascii(b, 23, 26) !== '\x9d\x01\x2a') return null
      return size(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff)
    case 'VP8L': {
      if (chunkBytes < 5 || b[20] !== 0x2f || (b[24]! & 0xe0) !== 0) return null
      const bits = u32le(b, 21)
      return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
    }
    case 'VP8X':
      // RFC 9649 要求读取器忽略 VP8X 保留位，尺寸只取画布字段。
      return chunkBytes >= 10 && b.length >= 30 ? size(u24le(b, 24) + 1, u24le(b, 27) + 1) : null
    default:
      return null
  }
}

function standaloneJpegMarker(marker: number): boolean {
  return marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)
}

function isJpegFrameMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
}

function readJpegSize(b: Uint8Array): PixelSize | null {
  // Walk the segments to the frame header (SOF0–SOF15 except DHT C4, JPG C8, DAC CC). An EXIF orientation of 5–8 (APP1,
  // IFD0 tag 0x0112) turns the image a quarter: it is shown, and laid out, with width and height swapped.
  let turned = false
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return null
    if (b[i + 1] === 0xff) { i++; continue }
    const marker = b[i + 1]!
    if (marker === 0xda || marker === 0xd9) return null
    if (standaloneJpegMarker(marker)) { i += 2; continue }
    const length = u16be(b, i + 2)
    if (marker === 0xe1) {
      // An XMP packet is APP1 too, often right after the EXIF one: only the EXIF segment names the orientation.
      const orientation = exifOrientation(b, i + 4, i + 2 + length)
      if (orientation !== null) turned = orientation >= 5 && orientation <= 8
    }
    if (isJpegFrameMarker(marker)) {
      if (length < 8) return null
      return turned ? size(u16be(b, i + 5), u16be(b, i + 7)) : size(u16be(b, i + 7), u16be(b, i + 5))
    }
    i += 2 + length
  }
  return null
}

/**
 * An image's pixel size, read from its header (PNG, JPEG, GIF, WebP), as the backend reads a managed upload's:
 * what a reader lays the image out by before any of its bytes arrive. Null when the header says nothing usable.
 */
export function imagePixelSize(b: Uint8Array): PixelSize | null {
  if (isPngHeader(b)) return readPngSize(b)
  if (b.length >= 10 && (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a')) return size(u16le(b, 6), u16le(b, 8))
  if (isWebpHeader(b)) return readWebpSize(b)
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return readJpegSize(b)
  return null
}

/** APP1 段内的 EXIF 方向；段不合法或未声明方向时返回 null，保留已读到的方向。 */
function exifOrientation(b: Uint8Array, at: number, end: number): number | null {
  if (end > b.length || ascii(b, at, at + 6) !== 'Exif\0\0') return null
  if (at + 14 > end) return null
  const t = at + 6
  const le = b[t] === 0x49 && b[t + 1] === 0x49
  const u16 = (i: number) => i + 2 > end ? -1 : le ? u16le(b, i) : u16be(b, i)
  const u32 = (i: number) => le ? u32le(b, i) : u32be(b, i)
  if ((!le && !(b[t] === 0x4d && b[t + 1] === 0x4d)) || u16(t + 2) !== 42) return null
  const offset = u32(t + 4)
  const ifd = t + offset
  if (offset < 8 || ifd + 2 > end) return null
  return readExifOrientationEntry(ifd, end, u16, u32)
}

function readExifOrientationEntry(ifd: number, end: number, u16: (i: number) => number, u32: (i: number) => number): number | null {
  for (let k = 0, n = u16(ifd); k < n; k++) {
    const entry = ifd + 2 + 12 * k
    if (entry + 12 > end) return null
    if (u16(entry) === 0x0112) {
      if (u16(entry + 2) !== 3 || u32(entry + 4) !== 1) return null
      const orientation = u16(entry + 8)
      return orientation >= 1 && orientation <= 8 ? orientation : null
    }
  }
  return null
}
