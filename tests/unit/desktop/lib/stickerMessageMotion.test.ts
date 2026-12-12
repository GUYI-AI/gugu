import { expect, it } from 'vitest'
import { boundedStickerMotion } from '@/lib/stickers/stickerMessageMotion'

const animated = Buffer.from('UklGRoQAAABXRUJQVlA4WAoAAAACAAAABwAABwAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAAcAAAcAAIwAAAJWUDhMDwAAAC8HwAEABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAcAAAcAAIwAAABWUDhMDwAAAC8HwAEABxDR//4HIqL/AQA=', 'base64')
const webp = (bytes: Uint8Array) => new Blob([new Uint8Array(bytes)], { type: 'image/webp' })

it('opens a bounded animation but not an oversized canvas, oversized file, or corrupt container', async () => {
  expect(await boundedStickerMotion(webp(animated))).toBe(true)
  const oversized = Buffer.from(animated)
  oversized.writeUIntLE(512, 24, 3) // Extended WebP stores width minus one.
  expect(await boundedStickerMotion(webp(oversized))).toBe(false)
  expect(await boundedStickerMotion(webp(Buffer.alloc(256 * 1024 + 1)))).toBe(false)
  expect(await boundedStickerMotion(webp(animated.subarray(0, -3)))).toBe(false)
  expect(await boundedStickerMotion(new Blob([new Uint8Array(animated)], { type: 'image/png' }))).toBe(false)
})
