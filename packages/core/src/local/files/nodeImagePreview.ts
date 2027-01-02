import { svgPixelSize } from '../../shared/imagePixelSize'

/**
 * An image's preview in the headless server, drawn by libvips through sharp: upright (EXIF orientation applied), 560 px
 * wide at most, PNG for a PNG (it may be transparent), JPEG otherwise. libvips decodes on its own threads, so the sending
 * process keeps answering. It loads with the first image (60–250 ms, kept off startup). Electron processes ask the
 * window's renderer instead (electron/imagePreview.ts): sharp's libvips clashes with the glib Electron loads on Linux. The
 * phone's runtime draws with photon (apps/mobile/runtime/image-preview.mjs). A format it cannot decode, or a binary that cannot load, rejects, and the offer warns it.
 */
export async function nodeImagePreview(original: Blob, contentType: string): Promise<Blob> {
  const { default: sharp } = await import('sharp')
  const png = contentType === 'image/png'
  const image = sharp(new Uint8Array(await original.arrayBuffer())).rotate().resize({ width: 560, withoutEnlargement: true })
  const bytes = await (png ? image.png() : image.jpeg({ quality: 80 })).toBuffer()
  return new Blob([new Uint8Array(bytes)], { type: png ? 'image/png' : 'image/jpeg' })
}

/**
 * An image scaled down in a plain-Node process, by the same libvips as its previews: upright, no wider (`fit: 'width'`) or
 * no longer on its long edge (`fit: 'edge'`) than `max` px, never enlarged. Electron's counterpart is its window's canvas
 * (electron/imagePreview.ts rendererScaleImage), with the same arguments and answer.
 */
export async function nodeScaleImage(
  bytes: Uint8Array,
  contentType: string,
  { fit, max, type, quality = 0.8 }: { fit: 'width' | 'edge'; max: number; type: 'image/webp' | 'image/jpeg'; quality?: number },
): Promise<{ bytes: Uint8Array; type: string; width: number; height: number }> {
  const { default: sharp } = await import('sharp')
  // An SVG is vector: drawn at the size asked for, not the few px its markup may state (72 is libvips' own density).
  const stated = contentType === 'image/svg+xml' ? svgPixelSize(bytes) : null
  const density = stated ? Math.min(100_000, Math.max(1, 72 * max / Math.max(stated.width, stated.height))) : undefined
  const image = sharp(bytes, density ? { density } : undefined).rotate().resize(fit === 'width' ? { width: max, withoutEnlargement: true } : { width: max, height: max, fit: 'inside', withoutEnlargement: true })
  const encoded = type === 'image/webp' ? image.webp({ quality: Math.round(quality * 100) }) : image.jpeg({ quality: Math.round(quality * 100) })
  const { data, info } = await encoded.toBuffer({ resolveWithObject: true })
  return { bytes: new Uint8Array(data), type, width: info.width, height: info.height }
}
