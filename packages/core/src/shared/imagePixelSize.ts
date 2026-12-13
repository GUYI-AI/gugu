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

/**
 * An SVG's size as its root tag states it: width and height in px, else its viewBox's, a missing one of the two taken
 * from the viewBox's shape. One with only a viewBox has no size of its own and, laid out by its pixels alone, is drawn
 * 0×0, so its message must carry this. Null: neither says, or a zero or negative size (nothing is drawn). The root tag
 * is the first <svg after the leading declarations and comments (not a sample tag inside one), its values may span lines
 * and hold a >. gugu-supabase blob-sniff svgSize reads by the same rules and the same case table: change both.
 */
export function svgPixelSize(b: Uint8Array): PixelSize | null {
  const head = new TextDecoder().decode(b.subarray(0, 4096))
  const tag = /^<svg(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/i.exec(head.slice(SVG_PRELUDE.exec(head)![0].length))?.[1] ?? ''
  const attributes = new Map([...tag.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(m => [m[1]!, (m[2] ?? m[3]!).trim()]))
  // One with a unit (%, em…) is relative and counts as unstated; a plain number is its size, zero and negative too.
  const length = (name: string) => { const value = attributes.get(name) ?? ''; return /^[-+]?(\d*\.)?\d+(px)?$/.test(value) ? parseFloat(value) : undefined }
  const [boxWidth = 0, boxHeight = 0] = (attributes.get('viewBox') ?? '').split(/[\s,]+/).map(Number).slice(2)
  const ratio = boxWidth > 0 && boxHeight > 0 ? boxWidth / boxHeight : undefined
  let width = length('width'), height = length('height')
  if (ratio && width === undefined && height === undefined) [width, height] = [boxWidth, boxHeight]
  else if (ratio && width !== undefined && height === undefined) height = width / ratio
  else if (ratio && width === undefined && height !== undefined) width = height * ratio
  if (width === undefined || height === undefined || width <= 0 || height <= 0) return null
  // Any size is valid SVG (1e12 too): scaled to SVG_MAX_SIDE on its long edge, its shape kept. The attachments service
  // reads the same first 4 KiB by the same rule (gugu-supabase blob-sniff svgSize), so sender and record agree.
  const scale = Math.min(1, SVG_MAX_SIDE / Math.max(width, height))
  return size(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
}
const SVG_MAX_SIDE = 16384
const SVG_PRELUDE = /^\uFEFF?\s*(?:<\?xml[^>]*\?>\s*)?(?:(?:<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)\s*)*/i
