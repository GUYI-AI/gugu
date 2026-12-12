import { ipcMain } from 'electron'
import { imagePixelSize } from '@gugu/core/shared/imagePixelSize'
import type { MacHelperClient } from './device-actions/native/mac-helper-client'

export function registerStickerTextIpc(getLocalVision: () => MacHelperClient | null, platform: NodeJS.Platform = process.platform) {
  let recognizing = false
  ipcMain.handle('stickers:recognize-text', async (event, image: unknown) => {
    if (platform !== 'darwin' || event.senderFrame !== event.sender.mainFrame || recognizing) return null
    if (!(image instanceof Uint8Array) || image.byteLength > 256 * 1024) return null
    const buffer = Buffer.from(image)
    if (buffer[0] !== 0x89 && buffer.toString('ascii', 8, 12) !== 'WEBP') return null
    const size = imagePixelSize(buffer)
    if (!size || size.width > 512 || size.height > 512) return null
    const vision = getLocalVision()
    if (!vision) return null
    recognizing = true
    try {
      const result = await vision.call<{ text: string }>('vision.ocr', { sticker: buffer.toString('base64') }, { timeoutMs: 5000 })
      return typeof result.text === 'string' ? result.text.slice(0, 1024) : null
    } finally { recognizing = false }
  })
}
