const MPEG1_BITRATE = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const MPEG2_BITRATE = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
const RATE = [44100, 48000, 32000]

export const ID3V1_BYTES = 128

/** ID3v1 has a TAG signature and fixed-width fields, with no checksum or length field. */
export function isId3v1Trailer(bytes) {
  return bytes.length === ID3V1_BYTES && bytes.subarray(0, 3).equals(Buffer.from('TAG'))
}

// A changed leading tag must still occupy exactly the original pre-audio range.
export function matchesId3v2Range(header, bytes) {
  if (header.length !== 10 || header.subarray(0, 3).toString('latin1') !== 'ID3') return false
  const version = header[3]
  const flags = header[5]
  if (version < 2 || version > 4 || header[4] === 255 || (flags & (2 ** (8 - version) - 1))) return false
  const size = header.subarray(6)
  return size.every(byte => byte < 128)
    && 10 + size.reduce((sum, byte) => sum * 128 + byte, 0) + (version === 4 && (flags & 16) ? 10 : 0) === bytes
}

function frameSize(input, index) {
  const version = (input[index + 1] >> 3) & 3
  const layer = (input[index + 1] >> 1) & 3
  const bitrate = input[index + 2] >> 4
  const rate = (input[index + 2] >> 2) & 3
  if (input[index] !== 255 || (input[index + 1] & 224) !== 224 || version === 1 || layer !== 1 || bitrate === 0 || bitrate === 15 || rate === 3) return 0
  const factor = version === 3 ? 1 : version === 2 ? 2 : 4
  const kbps = (version === 3 ? MPEG1_BITRATE : MPEG2_BITRATE)[bitrate]
  const padding = (input[index + 2] >> 1) & 1
  return Math.floor((version === 3 ? 144000 : 72000) * kbps * factor / RATE[rate]) + padding
}

/** A new epoch is allowed to start mid-frame. Keep only the complete Layer III frames from the first credible boundary. */
export function wholeFrames(input, aligned, finished) {
  let start = 0
  if (!aligned) {
    while (start + 4 <= input.length) {
      const size = frameSize(input, start)
      if (size && start + size > input.length - 4) {
        if (finished && start + size === input.length) break
        return { skip: start, data: Buffer.alloc(0), partial: true }
      }
      if (size && frameSize(input, start + size)) break
      start += 1
    }
  }
  let cursor = start
  while (cursor + 4 <= input.length) {
    const size = frameSize(input, cursor)
    if (!size || cursor + size > input.length) break
    cursor += size
  }
  return { skip: start, data: input.subarray(start, cursor), partial: cursor < input.length }
}
