import { platform } from '../../platform'

// The one way a picture goes onto the clipboard (image preview copy, share poster, annotate). The write itself is the
// platform's (platform/browserClipboard.ts on the web and phones, main on the desktop); this checks only what every host needs.

export function canWriteImageToClipboard(): boolean {
  return (
    typeof window !== 'undefined' &&
    !!window.isSecureContext &&
    typeof navigator.clipboard?.write === 'function' &&
    typeof ClipboardItem !== 'undefined'
  )
}

// Chromium requires PNG. Convert once here so menus and viewers both copy the original image, not a preview.
async function imageAsPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob
  const img = new Image()
  img.crossOrigin = 'anonymous'
  const objectUrl = URL.createObjectURL(blob)
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('image load failed'))
      img.src = objectUrl
    })
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas getContext failed')
    ctx.drawImage(img, 0, 0)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(png => png ? resolve(png) : reject(new Error('canvas toBlob failed')), 'image/png')
    })
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export async function writeImageBlobToClipboard(blob: Blob): Promise<void> {
  await platform.writeClipboardImage(await imageAsPngBlob(blob))
}
