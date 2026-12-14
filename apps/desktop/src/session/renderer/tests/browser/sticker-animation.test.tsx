import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { StickerWindow } from '@/components/chat/sticker-library/StickerWindow'
import { StickerThumbnailCache } from '@/lib/stickers/stickerThumbnailCache'
import { prepareSticker } from '@/lib/stickers/customStickerImage'
import { sourceFrames } from '@/lib/stickers/stickerMotion'
import { imagePixelSize } from '@gugu/core/shared/imagePixelSize'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@renderer/index.css'

/** Two-color, 1×1 GIF; each frame has a complete graphics control block and its own image. */
function gif(colors: number[], delay = 10) {
  const bytes = [71,73,70,56,57,97, 1,0,1,0,0x80,0,0, 255,0,0, 0,0,255]
  for (const c of colors) bytes.push(0x21,0xf9,4,0,delay,0,0,0, 0x2c,0,0,0,0,1,0,1,0,0, 2,2,c ? 0x4c : 0x44,1,0)
  return new File([Uint8Array.from([...bytes, 0x3b])], 'two-color.gif', { type: 'image/gif' })
}

it('retains both frames with matched full/96px timelines; rejects long inputs before writing', async () => {
  const normalized = await prepareSticker(gif([0, 1]))
  for (const [blob, edge] of [[normalized.thumbnail, 96], [normalized.picture, 1]] as const) {
    expect(blob.type).toBe('image/webp')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    expect(imagePixelSize(bytes)).toEqual({ width: edge, height: edge })
    expect(sourceFrames(bytes, blob.type)).toBe(2)
  }
  await expect(prepareSticker(gif(Array(21).fill(0)))).rejects.toMatchObject({ code: 'animated' })
  await expect(prepareSticker(gif([0, 1], 200))).rejects.toMatchObject({ code: 'animated' })
})

it('an animated tile plays only while in view; scrolling back reuses its decoded frames', async () => {
  const { thumbnail } = await prepareSticker(gif([0, 1]))
  const Decoder = (globalThis as typeof globalThis & { ImageDecoder: { prototype: { decode: (...args: unknown[]) => Promise<unknown> } } }).ImageDecoder
  const decode = vi.spyOn(Decoder.prototype, 'decode')
  const draw = vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage')
  const square = new OffscreenCanvas(96,96); square.getContext('2d')!.fillRect(0, 0, 96, 96)
  const still = await square.convertToBlob()
  const items = Array.from({ length: 90 }, (_, n) => ({ id: String(n), name: 'Tile ' + n, thumbnail: n ? still : thumbnail,
    tags: [], favorite: false, collectionId: null, lastPickedAt: null, addedAt: '', revision: 1 }))
  const host = document.body.appendChild(document.createElement('div')); host.style.width = '400px'; const root = createRoot(host)
  try {
    const show = (rows: typeof items) => root.render(<StickerWindow items={rows} loading={false} more={false} disabled={false} loadMore={() => {}} addLabel="Stickers" sendLabel={n => n} send={() => {}} manage={() => {}} />)
    show(items)
    await until('the visible animation has two frames', () => decode.mock.calls.length === 2)
    const port = host.querySelector<HTMLElement>('[data-sticker-window]')!
    const ct = host.querySelector<HTMLCanvasElement>('[data-tile="0"] canvas')!.getContext('2d')
    const count = () => draw.mock.contexts.filter(c => c === ct).length
    await until('the visible animation loops', () => count() >= 3)
    port.scrollTop = 1000
    await until('out-of-view item unmounted', () => !host.querySelector('[data-tile="0"]'))
    const before = count()
    await new Promise(r => setTimeout(r, 350))
    expect(count()).toBe(before)
    // A refetched page returns a different Blob for the same immutable sticker ID.
    show([{ ...items[0]!, thumbnail: new Blob([thumbnail], { type: thumbnail.type }) }, ...items.slice(1)])
    port.scrollTop = 0
    await until('scrolling back draws frames again', () => !!host.querySelector<HTMLCanvasElement>('[data-tile="0"] canvas')?.getContext('2d')?.getImageData(47,47,1,1).data[3])
    expect(decode).toHaveBeenCalledTimes(2)
    const grid = host.querySelector<HTMLElement>('.gg-sticker-grid-window')!
    const style = getComputedStyle(grid)
    const columns = style.gridTemplateColumns.split(' ').length
    const pitch = grid.querySelector('[data-tile]')!.getBoundingClientRect().height + Number.parseFloat(style.rowGap)
    // The virtual window includes partial visible rows, not an overscan buffer or the whole shelf.
    const visibleRows = Math.ceil((port.scrollTop + port.getBoundingClientRect().height) / pitch) - Math.floor(port.scrollTop / pitch)
    const mounted = host.querySelectorAll('[data-tile]').length
    expect(mounted).toBeLessThanOrEqual(visibleRows * columns)
    expect(mounted).toBeLessThan(items.length / 2)
    expect(host.querySelector(`[data-tile="${items.length - 1}"]`)).toBeNull()
  } finally { root.unmount(); host.remove(); draw.mockRestore(); decode.mockRestore() }
})

it('draws a refreshed thumbnail after one read fails without remounting the sticker', async () => {
  const square = new OffscreenCanvas(1, 1)
  square.getContext('2d')!.fillRect(0, 0, 1, 1)
  const file = await square.convertToBlob()
  const failed = new Blob([file], { type: file.type })
  vi.spyOn(failed, 'arrayBuffer').mockRejectedValueOnce(new Error('temporary read failure'))
  const acquire = vi.spyOn(StickerThumbnailCache.prototype, 'acquire')
  const host = document.body.appendChild(document.createElement('div'))
  host.style.width = '400px'
  const root = createRoot(host)
  const show = (thumbnail: Blob) => root.render(<StickerWindow items={[{ id: 'same', name: 'tile', thumbnail }]}
    loading={false} more={false} disabled={false} addLabel="Stickers" sendLabel={name => name} send={() => {}} />)
  try {
    show(failed)
    await until('the first read failed', () => !!host.textContent?.includes('□'))
    const tile = host.querySelector('[data-tile="0"]')!
    show(file)
    await until('the refreshed blob is requested', () => acquire.mock.calls.length === 2)
    await acquire.mock.results[1]!.value.frames
    expect(host.querySelector('[data-tile="0"]')).toBe(tile)
    const canvas = tile.querySelector('canvas')
    expect(canvas?.getContext('2d')?.getImageData(47, 47, 1, 1).data[3]).toBe(255)
    await until('the recovered tile is displayed', () => !!canvas?.checkVisibility() && !tile.textContent?.includes('□'))
  } finally { root.unmount(); host.remove(); acquire.mockRestore() }
})
