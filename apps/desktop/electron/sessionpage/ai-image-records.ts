import { randomUUID } from 'node:crypto'
import { crc32, inflateSync } from 'node:zlib'
import type { GeneratedImage } from '../mcp/gugu-image-generation'

// @@@ai-image-records - drawing the mark keeps none of a file's records, so they are carried from the picture as it came
// into the drawn one: EXIF (turned upright, as the pixels now are), XMP and the other text a PNG or JPEG holds. The
// AIGC record of GB 45438-2025 appendix E goes into the XMP (《人工智能生成合成内容标识办法》 art. 5). A content
// credential (C2PA) is not carried: it signs the pixels as they were.

/** A file's records: `others` are whole chunks or segments kept as they are. */
type Records = { exif?: Buffer; xmp?: string; others: Buffer[] }

const EXIF_HEAD = Buffer.from('Exif\0\0', 'latin1')
const XMP_HEAD = Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1')
const XMP_MORE_HEAD = Buffer.from('http://ns.adobe.com/xmp/extension/\0', 'latin1')
const PNG_XMP_KEY = Buffer.from('XML:com.adobe.xmp\0', 'latin1')
const PNG_TEXT = ['tEXt', 'zTXt', 'iTXt']
/** JPEG segments that are records of the picture: a comment, and the IPTC block. */
const JPEG_COMMENT = 0xfe, JPEG_IPTC = 0xed, JPEG_APP0 = 0xe0, JPEG_APP1 = 0xe1, JPEG_SCAN = 0xda

const starts = (data: Buffer, head: Buffer) => data.subarray(0, head.length).equals(head)

function* pngChunks(file: Buffer) {
  for (let at = 8; at + 12 <= file.length;) {
    const end = at + 12 + file.readUInt32BE(at)
    yield { type: file.toString('latin1', at + 4, at + 8), data: file.subarray(at + 8, end - 4), whole: file.subarray(at, end) }
    at = end
  }
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const length = Buffer.alloc(4), check = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  check.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, check])
}

/**
 * The text after the keyword of a `tEXt`, `zTXt` or `iTXt` chunk. Writers use all three for XMP: `zTXt` and `iTXt` may be
 * compressed, and `iTXt` names a language and a translated keyword first.
 */
function pngText(type: string, data: Buffer): string {
  if (type === 'tEXt') return data.toString('latin1')
  if (type === 'zTXt') return inflateSync(data.subarray(1)).toString('utf8')
  const compressed = data[0] === 1
  const text = data.subarray(data.indexOf(0, data.indexOf(0, 2) + 1) + 1)
  return (compressed ? inflateSync(text) : text).toString('utf8')
}

const png = {
  read(file: Buffer): Records {
    const records: Records = { others: [] }
    for (const { type, data, whole } of pngChunks(file)) {
      if (type === 'eXIf') records.exif = data
      else if (PNG_TEXT.includes(type) && starts(data, PNG_XMP_KEY)) records.xmp = pngText(type, data.subarray(PNG_XMP_KEY.length))
      else if (PNG_TEXT.includes(type)) records.others.push(whole)
    }
    return records
  },
  write(file: Buffer, { exif, xmp, others }: Records): Buffer {
    const parts = [file.subarray(0, 8)]
    for (const { type, whole } of pngChunks(file)) {
      if (type === 'eXIf' || PNG_TEXT.includes(type)) continue
      parts.push(whole)
      if (type !== 'IHDR') continue
      if (exif) parts.push(pngChunk('eXIf', exif))
      // Not compressed, no language, no translated keyword.
      if (xmp) parts.push(pngChunk('iTXt', Buffer.concat([PNG_XMP_KEY, Buffer.from([0, 0, 0, 0]), Buffer.from(xmp, 'utf8')])))
      parts.push(...others)
    }
    return Buffer.concat(parts)
  },
}

/** The segments before the picture's data, and everything from there on. */
function jpegSegments(file: Buffer) {
  const segments: { marker: number; data: Buffer; whole: Buffer }[] = []
  let at = 2
  while (at + 4 <= file.length && file[at] === 0xff && file[at + 1] !== JPEG_SCAN) {
    if (file[at + 1] === 0xff) { at += 1; continue }
    const end = at + 2 + file.readUInt16BE(at + 2)
    segments.push({ marker: file[at + 1]!, data: file.subarray(at + 4, end), whole: file.subarray(at, end) })
    at = end
  }
  return { segments, rest: file.subarray(at) }
}

function jpegSegment(marker: number, data: Buffer): Buffer {
  if (data.length + 2 > 0xffff) throw new Error('The picture\'s records are too long for one JPEG segment')
  const head = Buffer.from([0xff, marker, 0, 0])
  head.writeUInt16BE(data.length + 2, 2)
  return Buffer.concat([head, data])
}

const jpeg = {
  read(file: Buffer): Records {
    const records: Records = { others: [] }
    for (const { marker, data, whole } of jpegSegments(file).segments) {
      if (marker === JPEG_APP1 && starts(data, EXIF_HEAD)) records.exif = data.subarray(EXIF_HEAD.length)
      else if (marker === JPEG_APP1 && starts(data, XMP_HEAD)) records.xmp = data.subarray(XMP_HEAD.length).toString('utf8')
      else if ((marker === JPEG_APP1 && starts(data, XMP_MORE_HEAD)) || marker === JPEG_COMMENT || marker === JPEG_IPTC) records.others.push(whole)
    }
    return records
  },
  write(file: Buffer, { exif, xmp, others }: Records): Buffer {
    const { segments, rest } = jpegSegments(file)
    const own = segments.filter(({ marker }) => ![JPEG_APP1, JPEG_COMMENT, JPEG_IPTC].includes(marker))
    return Buffer.concat([
      file.subarray(0, 2),
      // JFIF's own segment stays first.
      ...own.filter(({ marker }) => marker === JPEG_APP0).map(({ whole }) => whole),
      ...exif ? [jpegSegment(JPEG_APP1, Buffer.concat([EXIF_HEAD, exif]))] : [],
      ...xmp ? [jpegSegment(JPEG_APP1, Buffer.concat([XMP_HEAD, Buffer.from(xmp, 'utf8')]))] : [],
      ...others,
      ...own.filter(({ marker }) => marker !== JPEG_APP0).map(({ whole }) => whole),
      rest,
    ])
  },
}

function* webpChunks(file: Buffer) {
  for (let at = 12; at + 8 <= file.length;) {
    const size = file.readUInt32LE(at + 4)
    yield { type: file.toString('latin1', at, at + 4), data: file.subarray(at + 8, at + 8 + size) }
    at += 8 + size + (size & 1)
  }
}

function webpChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.write(type, 'latin1')
  head.writeUInt32LE(data.length, 4)
  // Chunks start on even bytes.
  return Buffer.concat([head, data, Buffer.alloc(data.length & 1)])
}

/** The extended header a WebP needs to hold records: its flags and the canvas size, read from the picture's own chunk. */
function webpHeader(chunks: { type: string; data: Buffer }[]): Buffer {
  const present = chunks.find(({ type }) => type === 'VP8X')
  if (present) return Buffer.from(present.data)
  const lossy = chunks.find(({ type }) => type === 'VP8 ')?.data
  const lossless = chunks.find(({ type }) => type === 'VP8L')?.data
  if (!lossy && !lossless) throw new Error('The drawn WebP holds no picture')
  const packed = lossless?.readUInt32LE(1) ?? 0
  const width = lossy ? lossy.readUInt16LE(6) & 0x3fff : (packed & 0x3fff) + 1
  const height = lossy ? lossy.readUInt16LE(8) & 0x3fff : ((packed >>> 14) & 0x3fff) + 1
  const header = Buffer.alloc(10)
  if (lossless && (packed >>> 28) & 1) header[0] = 0x10
  header.writeUIntLE(width - 1, 4, 3)
  header.writeUIntLE(height - 1, 7, 3)
  return header
}

const webp = {
  read(file: Buffer): Records {
    const records: Records = { others: [] }
    for (const { type, data } of webpChunks(file)) {
      if (type === 'EXIF') records.exif = starts(data, EXIF_HEAD) ? data.subarray(EXIF_HEAD.length) : data
      else if (type === 'XMP ') records.xmp = data.toString('utf8')
    }
    return records
  },
  write(file: Buffer, { exif, xmp }: Records): Buffer {
    const chunks = [...webpChunks(file)]
    const header = webpHeader(chunks)
    header[0] = (header[0]! & ~0x0c) | (exif ? 0x08 : 0) | (xmp ? 0x04 : 0)
    const body = Buffer.concat([
      Buffer.from('WEBP', 'latin1'),
      webpChunk('VP8X', header),
      ...chunks.filter(({ type }) => !['VP8X', 'EXIF', 'XMP '].includes(type)).map(({ type, data }) => webpChunk(type, data)),
      ...exif ? [webpChunk('EXIF', exif)] : [],
      ...xmp ? [webpChunk('XMP ', Buffer.from(xmp, 'utf8'))] : [],
    ])
    return webpChunk('RIFF', body)
  },
}

const FORMATS = { 'image/png': png, 'image/jpeg': jpeg, 'image/webp': webp } satisfies Record<GeneratedImage['contentType'], unknown>

/**
 * EXIF for the drawn picture: its pixels are upright, and its second directory (the thumbnail, which would show the
 * picture unmarked) is cut off. Bytes that are no TIFF header are no EXIF, and are left behind.
 */
function uprightExif(tiff: Buffer): Buffer | undefined {
  const order = tiff.toString('latin1', 0, 2)
  if ((order !== 'II' && order !== 'MM') || tiff.length < 8) return undefined
  const little = order === 'II'
  const exif = Buffer.from(tiff)
  const short = (at: number) => little ? exif.readUInt16LE(at) : exif.readUInt16BE(at)
  const directory = little ? exif.readUInt32LE(4) : exif.readUInt32BE(4)
  if (directory + 2 > exif.length) return undefined
  const end = directory + 2 + short(directory) * 12
  if (end + 4 > exif.length) return undefined
  for (let entry = directory + 2; entry < end; entry += 12) {
    if (short(entry) !== 0x0112) continue
    if (little) exif.writeUInt16LE(1, entry + 8)
    else exif.writeUInt16BE(1, entry + 8)
  }
  exif.writeUInt32LE(0, end)
  return exif
}

const AIGC_ELEMENT = /<([\w.-]+):AIGC(?:\s[^>]*)?>([\s\S]*?)<\/\1:AIGC>/
const AIGC_ATTRIBUTE = /\s[\w.-]+:AIGC\s*=\s*(?:"([^"]*)"|'([^']*)')/
const unescapeXml = (text: string) => text.replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&#34;/g, '"')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** What the record a picture came with says, or nothing where it has none that reads. */
function theirRecord(xmp: string): Record<string, string> {
  const element = AIGC_ELEMENT.exec(xmp)?.[2]
  const attribute = AIGC_ATTRIBUTE.exec(xmp)
  const written = element ?? attribute?.[1] ?? attribute?.[2]
  if (written === undefined) return {}
  try {
    const value: unknown = JSON.parse(unescapeXml(written.trim()))
    return value && typeof value === 'object' ? value as Record<string, string> : {}
  } catch { return {} }
}

/**
 * The XMP with the AIGC record in it, under TC260's namespace, everything else as it was. A model's own record keeps what
 * it says of the making (its producer and number), and names `producer`, this service, as the one passing it on; without
 * one this service is both (appendix E, note to b).
 */
function recordedXmp(theirs: string | undefined, producer: string): string {
  const id = randomUUID()
  const made = theirs ? theirRecord(theirs) : {}
  const record = JSON.stringify({
    Label: made.Label ?? '1', ContentProducer: made.ContentProducer ?? producer, ProduceID: made.ProduceID ?? id,
    ReservedCode1: made.ReservedCode1 ?? '', ContentPropagator: producer, PropagateID: id, ReservedCode2: made.ReservedCode2 ?? '',
  })
  const description = '<rdf:Description rdf:about="" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" '
    + `xmlns:TC260="http://www.tc260.org.cn/ns/AIGC/1.0/"><TC260:AIGC>${escapeXml(record)}</TC260:AIGC></rdf:Description>`
  const kept = theirs?.replace(new RegExp(AIGC_ELEMENT, 'g'), '').replace(new RegExp(AIGC_ATTRIBUTE, 'g'), '').replace(/\0+$/, '')
  const close = kept?.match(/<\/(?:[\w.-]+:)?RDF>/)?.[0]
  if (kept && close) return kept.replace(close, () => description + close)
  return '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/">'
    + `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${description}</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`
}

/** `drawn` with the records of `original`, the picture it was drawn from, and the AIGC record naming `producer`. */
export function withAiRecords(original: Uint8Array, drawn: Uint8Array, contentType: GeneratedImage['contentType'], producer: string): Uint8Array {
  const format = FORMATS[contentType]
  const records = format.read(Buffer.from(original))
  return new Uint8Array(format.write(Buffer.from(drawn), {
    exif: records.exif && uprightExif(records.exif),
    xmp: recordedXmp(records.xmp, producer),
    others: records.others,
  }))
}
