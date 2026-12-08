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

// blob 必须已 resolve 且为 PNG——Chromium 剪贴板图片只收 image/png,其它类型会被
// write() 拒绝,症状是「复制悄悄没生效」;在唯一通道上 fail loud,把先转码的要求抛回调用方
// (转码参考 ImagePreviewProvider.fetchImageAsPngBlob)。失败向上抛,toast/降级由调用方决定。
export async function writeImageBlobToClipboard(blob: Blob): Promise<void> {
  if (blob.type && blob.type !== 'image/png') {
    throw new Error(`[imageClipboard] clipboard images require image/png; received ${blob.type}; convert to PNG first`)
  }
  await platform.writeClipboardImage(blob)
}
