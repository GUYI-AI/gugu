/** Browser encoders may attach their own ICC or text chunks to fresh pixels. Strip them before a network write.
 * Canvas drawing uses its default sRGB color space; no supplied EXIF/ICC/XMP metadata survives normalization.
 */
const ascii = (bytes: Uint8Array, offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4))
const pngChunks = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'sRGB', 'gAMA', 'cHRM', 'pHYs', 'cICP', 'sBIT'])
const webpChunks = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH'])

function pngPixels(bytes: Uint8Array<ArrayBuffer>, original: Blob) {
  const view = new DataView(bytes.buffer)
  const parts = [bytes.subarray(0, 8)]
  let offset = 8
  let filtered = false
  while (offset + 12 <= bytes.length) {
    const end = offset + 12 + view.getUint32(offset)
    if (end > bytes.length) throw new Error('Invalid PNG output')
    if (pngChunks.has(ascii(bytes, offset + 4))) parts.push(bytes.subarray(offset, end))
    else filtered = true
    offset = end
  }
  if (offset !== bytes.length) throw new Error('Invalid PNG output')
  return filtered ? new Blob(parts, { type: original.type }) : original
}

function webpPixels(bytes: Uint8Array<ArrayBuffer>, original: Blob) {
  const view = new DataView(bytes.buffer)
  const header = bytes.subarray(0, 12)
  const parts = [header]
  let offset = 12, size = 4, filtered = false
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset + 4, true)
    const end = offset + 8 + length + length % 2
    if (end > bytes.length) throw new Error('Invalid WebP output')
    const tag = ascii(bytes, offset)
    if (webpChunks.has(tag)) {
      if (tag === 'VP8X') {
        if (length !== 10) throw new Error('Invalid WebP canvas header')
        // Only the alpha feature bit is valid here. Unsupported chunks and their feature flags must agree.
        const features = bytes[offset + 8] ?? 0
        if (features & 2) throw new Error('Expected still WebP output')
        if (features & 0xef) { bytes[offset + 8] = features & 0x10; filtered = true }
      }
      parts.push(bytes.subarray(offset, end))
      size += end - offset
    } else filtered = true
    offset = end
  }
  if (offset !== bytes.length) throw new Error('Invalid WebP output')
  if (!filtered) return original
  view.setUint32(4, size, true)
  return new Blob(parts, { type: original.type })
}

export async function staticStickerRaster(encoded: Blob): Promise<Blob> {
  const bytes = new Uint8Array(await encoded.arrayBuffer())
  if (encoded.type === 'image/png' && bytes[0] === 0x89 && ascii(bytes, 12) === 'IHDR') return pngPixels(bytes, encoded)
  if (encoded.type === 'image/webp' && ascii(bytes, 0) === 'RIFF' && ascii(bytes, 8) === 'WEBP') return webpPixels(bytes, encoded)
  throw new Error('Unsupported encoded sticker')
}
