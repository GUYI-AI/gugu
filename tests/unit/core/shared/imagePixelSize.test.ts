import { describe, expect, it } from 'vitest'
import { imagePixelSize, svgPixelSize } from '../../../../packages/core/src/shared/imagePixelSize'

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

describe('svgPixelSize', () => {
  const svg = (attributes: string) => new TextEncoder().encode(`<?xml version="1.0"?>\n<!-- drawn -->\n<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>\n<rect width="10" height="10"/></svg>`)

  it('reads width and height, else the viewBox, keeping its shape', () => {
    expect(svgPixelSize(svg('width="120" height=\'60px\''))).toEqual({ width: 120, height: 60 })
    // Only a viewBox: no size of its own, drawn 0×0 when its message carries none.
    expect(svgPixelSize(svg('viewBox="0 0 400 200"'))).toEqual({ width: 400, height: 200 })
    expect(svgPixelSize(svg('width="100" viewBox="0,0,400,200"'))).toEqual({ width: 100, height: 50 })
    expect(svgPixelSize(svg('width="50%"\n  viewBox="0 0 30 90.4"'))).toEqual({ width: 30, height: 90 })
  })

  it('says nothing when the markup states no size', () => {
    expect(svgPixelSize(svg(''))).toBeNull()
    expect(svgPixelSize(svg('width="2em" height="1em"'))).toBeNull()
    expect(svgPixelSize(new TextEncoder().encode('not a picture'))).toBeNull()
    expect(svgPixelSize(svg('width="0" height="10"'))).toBeNull()
    expect(svgPixelSize(svg('viewBox="0 0 -400 200"'))).toBeNull()
    expect(svgPixelSize(svg('width="-100" viewBox="0 0 400 200"'))).toBeNull()
    expect(svgPixelSize(svg('width="10" height="-1"'))).toBeNull()
  })

  // The same table as gugu-supabase attachmentsDirect's SVG settle case: the root tag as an XML parser reads it.
  it('reads the root tag whole: values over lines or holding a >, none from another value or a sample tag in a comment', () => {
    expect(svgPixelSize(svg('\n  width="120"\n  viewBox="0 0\n    400 200"'))).toEqual({ width: 120, height: 60 })
    expect(svgPixelSize(svg('aria-label="Revenue > Forecast" viewBox="0 0 400 200"'))).toEqual({ width: 400, height: 200 })
    expect(svgPixelSize(svg(`data-note=' width="10" height="10"' viewBox="0 0 400 200"`))).toEqual({ width: 400, height: 200 })
    expect(svgPixelSize(new TextEncoder().encode('<!-- e.g. <svg width="10" height="10"> -->\n<svg viewBox="0 0 400 200"><rect/></svg>'))).toEqual({ width: 400, height: 200 })
    // Only an <svg element is one: another root whose name starts with svg is a plain XML file to the service too.
    expect(svgPixelSize(new TextEncoder().encode('<svgCollection width="40" height="50"/>'))).toBeNull()
  })

  it('keeps a huge size\'s shape at a size a record holds', () => {
    expect(svgPixelSize(svg('viewBox="0 0 99999999999 49999999999.5"'))).toEqual({ width: 16384, height: 8192 })
  })
})
