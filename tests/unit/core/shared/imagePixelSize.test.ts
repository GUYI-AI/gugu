import { describe, expect, it } from 'vitest'
import { imagePixelSize } from '../../../../packages/core/src/shared/imagePixelSize'

const ascii = (text: string) => Array.from(text, (character) => character.charCodeAt(0))

function jpegSegment(marker: number, payload: readonly number[]) {
  const length = payload.length + 2
  return [0xff, marker, length >>> 8, length & 0xff, ...payload]
}

function orientedJpeg(orientation: number, littleEndian: boolean): Uint8Array {
  const exif = new Uint8Array(32)
  exif.set(ascii('Exif\0\0'))
  exif.set(ascii(littleEndian ? 'II' : 'MM'), 6)
  const tiff = new DataView(exif.buffer, 6)
  tiff.setUint16(2, 42, littleEndian)
  tiff.setUint32(4, 8, littleEndian)
  tiff.setUint16(8, 1, littleEndian)
  tiff.setUint16(10, 0x0112, littleEndian)
  tiff.setUint16(12, 3, littleEndian)
  tiff.setUint32(14, 1, littleEndian)
  tiff.setUint16(18, orientation, littleEndian)
  return Uint8Array.from([
    0xff, 0xd8,
    ...jpegSegment(0xe1, [...exif]),
    ...jpegSegment(0xe1, ascii('http://ns.adobe.com/xap/1.0/\0')),
    ...jpegSegment(0xc0, [8, 0, 5, 0, 9, 1]),
  ])
}

describe('image dimensions from upload headers', () => {
  it.each([true, false])('keeps the EXIF orientation across a later XMP packet (little endian = %s)', (littleEndian) => {
    expect(imagePixelSize(orientedJpeg(6, littleEndian))).toEqual({ width: 5, height: 9 })
    expect(imagePixelSize(orientedJpeg(1, littleEndian))).toEqual({ width: 9, height: 5 })
    expect(imagePixelSize(orientedJpeg(9, littleEndian))).toEqual({ width: 9, height: 5 })
  })

  it('reads GIF logical screen dimensions in little-endian order', () => {
    const gif = Uint8Array.from([...ascii('GIF87a'), 0x23, 0x01, 0x56, 0x04])
    expect(imagePixelSize(gif)).toEqual({ width: 0x0123, height: 0x0456 })
    expect(imagePixelSize(gif.subarray(0, 9))).toBeNull()
  })

  it('reads the VP8X canvas from a full chunk and ignores its reserved bits', () => {
    const webp = Uint8Array.from([
      ...ascii('RIFF'), 22, 0, 0, 0, ...ascii('WEBPVP8X'),
      10, 0, 0, 0, 0xe1, 0xff, 0xff, 0xff, 2, 0, 0, 4, 0, 0,
    ])
    expect(imagePixelSize(webp)).toEqual({ width: 3, height: 5 })
    expect(imagePixelSize(webp.subarray(0, 29))).toBeNull()
    webp[16] = 9
    expect(imagePixelSize(webp)).toBeNull()
  })
})
