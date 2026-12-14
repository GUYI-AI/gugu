import { expect, it, vi } from 'vitest'
import {
  knownPictureSize,
  rememberPictureSize,
  resetPictureSizesForTest,
} from '../../../../apps/desktop/src/lib/files/pictureSizes'

it('keeps a recently decoded picture at capacity without writing the same size again', () => {
  const wide = { width: 1000, height: 250 }
  let stored = JSON.stringify(Array.from({ length: 2000 }, (_, i) => [`file:${i}`, [wide.width, wide.height]]))
  let writes = 0
  vi.stubGlobal('localStorage', {
    getItem: () => stored,
    setItem: (_key: string, value: string) => { stored = value; writes++ },
  })
  resetPictureSizesForTest()
  try {
    rememberPictureSize('file:0', wide)
    rememberPictureSize('file:0', wide)
    expect(writes).toBe(0)

    rememberPictureSize('file:new', { width: 320, height: 240 })
    expect(writes).toBe(1)
    resetPictureSizesForTest()
    expect(knownPictureSize('file:0')).toEqual(wide)
    expect(knownPictureSize('file:1')).toBeUndefined()
    expect(knownPictureSize('file:new')).toEqual({ width: 320, height: 240 })

    rememberPictureSize('file:0', { width: 140, height: 180 })
    expect(writes).toBe(2)
    resetPictureSizesForTest()
    expect(knownPictureSize('file:0')).toEqual({ width: 140, height: 180 })
  } finally {
    resetPictureSizesForTest()
    vi.unstubAllGlobals()
  }
})
