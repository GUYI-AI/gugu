import { expect, it, vi } from 'vitest'
import type { MacHelperClient } from '../../../../apps/desktop/electron/device-actions/native/mac-helper-client'
import { registerStickerTextIpc } from '../../../../apps/desktop/electron/sticker-text-ipc'

const { handle } = vi.hoisted(() => ({ handle: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle } }))

const frame = {}
const top = { sender: { mainFrame: frame }, senderFrame: frame }
const child = { sender: { mainFrame: frame }, senderFrame: {} }
function png(width: number, height: number) {
  const header = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex')
  header.writeInt32BE(width, 16); header.writeInt32BE(height, 20)
  return header
}

it('only sends bounded image bytes from the main renderer to local Vision', async () => {
  const call = vi.fn(async () => ({ text: '你好' }))
  registerStickerTextIpc(() => ({ call } as unknown as MacHelperClient), 'darwin')
  const [channel, listener] = handle.mock.lastCall!
  expect(channel).toBe('stickers:recognize-text')
  expect(await listener(child, png(32, 32))).toBeNull()
  expect(await listener(top, { path: '/other/image.png' })).toBeNull()
  expect(await listener(top, png(513, 1))).toBeNull()
  expect(await listener(top, Buffer.alloc(262145))).toBeNull()
  expect(call).not.toHaveBeenCalled()
  const input = png(32, 32)
  expect(await listener(top, input)).toBe('你好')
  expect(call).toHaveBeenCalledExactlyOnceWith('vision.ocr', { sticker: input.toString('base64') }, { timeoutMs: 5000 })
})

it('never initializes Vision on an unsupported platform', async () => {
  const initialize = vi.fn(() => null)
  registerStickerTextIpc(initialize, 'linux')
  expect(await handle.mock.lastCall![1](top, png(16, 16))).toBeNull()
  expect(initialize).not.toHaveBeenCalled()
})
