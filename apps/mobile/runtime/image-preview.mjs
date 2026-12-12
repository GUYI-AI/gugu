import photon from '@silvia-odwyer/photon-node'
import { applyExifOrientation } from '@earendil-works/pi-coding-agent/exif-orientation'

const WIDTH = 560

/**
 * An image's preview on the phone, drawn by photon: the image library Pi already ships in this runtime, so the phone
 * carries one. Same preview as core's nodeImagePreview on the server: upright (Pi's own EXIF handling), 560 px wide at
 * most, PNG for a PNG (it may be transparent), JPEG otherwise. A format photon cannot decode rejects, and the offer warns.
 */
export async function phoneImagePreview(original, contentType) {
  const bytes = new Uint8Array(await original.arrayBuffer())
  const decoded = photon.PhotonImage.new_from_byteslice(bytes)
  const image = applyExifOrientation(photon, decoded, bytes)
  if (image !== decoded) decoded.free()
  const width = image.get_width()
  const scaled = width > WIDTH ? photon.resize(image, WIDTH, Math.max(1, Math.round(image.get_height() * WIDTH / width)), photon.SamplingFilter.Lanczos3) : image
  try {
    const png = contentType === 'image/png'
    return new Blob([png ? scaled.get_bytes() : scaled.get_bytes_jpeg(80)], { type: png ? 'image/png' : 'image/jpeg' })
  } finally {
    if (scaled !== image) scaled.free()
    image.free()
  }
}

/** Same bounded scaler seam used by shared agent sticker admission; PNG preserves alpha without new dependencies. */
export async function phoneStickerScale(bytes, _type, { max }) {
  const decoded = photon.PhotonImage.new_from_byteslice(bytes)
  const image = applyExifOrientation(photon, decoded, bytes)
  if (image !== decoded) decoded.free()
  const factor = Math.min(1, max / Math.max(image.get_width(), image.get_height()))
  const scaled = factor < 1 ? photon.resize(image, Math.max(1, Math.round(image.get_width() * factor)), Math.max(1, Math.round(image.get_height() * factor)), photon.SamplingFilter.Lanczos3) : image
  try { return { bytes: scaled.get_bytes(), type: 'image/png' } }
  finally { if (scaled !== image) scaled.free(); image.free() }
}
