import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, inflateSync } from 'node:zlib'
import type { ApplicationIconCatalog } from '../../apps/desktop/shared/application-icon'

// Node resolves the module URL but preserves symlinked checkout paths in argv.
// A lexical comparison can silently skip staging even on macOS /tmp.
export function isApplicationIconCommand(moduleUrl: string): boolean {
  const entry = process.argv[1]
  return !!entry && existsSync(entry) && realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl))
}

// Only messages created here are safe to surface in a release log. Native errors
// and JSON parse errors can include the input directory or part of the catalog.
export class ApplicationIconInputError extends Error {}

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z][a-z0-9]{0,31}$/.test(id)
    && !/^(?:default|auto|aux|con|prn|nul|com[1-9]|lpt[1-9])$/.test(id)
}

function isOrigin(key: string): boolean {
  const url = URL.parse(key)
  return url?.protocol === 'https:' && url.origin === key && !url.hostname.includes('*')
}

/** The only accepted mapping is a complete canonical origin to one packaged identifier. */
export function validateApplicationIcons(catalog: ApplicationIconCatalog): string[] {
  const { icons, servers } = catalog ?? {}
  if (!Array.isArray(icons) || !servers || typeof servers !== 'object' || Array.isArray(servers)) {
    throw new ApplicationIconInputError('Expected an application icon list and server map')
  }
  const ids = new Set<string>()
  for (const icon of icons) {
    const id = icon?.id
    if (!validId(id) || ids.has(id)) throw new ApplicationIconInputError('Invalid or duplicate application icon id')
    ids.add(id)
  }
  const used = new Set<string>()
  for (const [origin, id] of Object.entries(servers)) {
    if (!isOrigin(origin) || !ids.has(id)) throw new ApplicationIconInputError('Unknown application icon or invalid HTTPS origin')
    used.add(id)
  }
  if (ids.size !== used.size) throw new ApplicationIconInputError('Unreferenced application icon')
  return [...ids]
}

// This runs before dependency installation. The native packaging step also
// decodes and re-encodes every PNG, stripping metadata before distribution.
function checkScanlines(data: Buffer[]): void {
  const stride = 1 + 3 * 1024
  const expected = 1024 * stride
  const pixels = inflateSync(Buffer.concat(data), { maxOutputLength: expected })
  if (pixels.length !== expected) throw new ApplicationIconInputError('Incomplete PNG scanlines')
  for (let i = 0; i < expected; i += stride) {
    if (pixels[i] > 4) throw new ApplicationIconInputError('Invalid PNG filter')
  }
}

function* pngChunks(input: Buffer) {
  let offset = 8
  while (offset + 12 <= input.length) {
    const end = offset + 8 + input.readUInt32BE(offset)
    const kind = input.toString('latin1', offset + 4, offset + 8)
    if (end + 4 > input.length || !/^[a-zA-Z]{2}[A-Z][a-zA-Z]$/.test(kind)
      || crc32(input.subarray(offset + 4, end)) !== input.readUInt32BE(end)) {
      throw new ApplicationIconInputError('Invalid PNG chunk')
    }
    yield { kind, bytes: input.subarray(offset + 8, end), last: end + 4 === input.length }
    offset = end + 4
  }
}

function isPalette(bytes: Buffer) {
  return bytes.length > 0 && bytes.length <= 768 && bytes.length % 3 === 0
}

// RGB8 has one header, an optional suggested palette, one consecutive run of
// image data and one final end chunk. Ancillary metadata is discarded at build time.
function checkedPng(input: Buffer) {
  const header = '89504e470d0a1a0a0000000d4948445200000400000004000802000000'
  if (input.subarray(0, 29).toString('hex') !== header) throw new ApplicationIconInputError('Expected 1024px RGB PNG')
  const chunks = pngChunks(input)
  chunks.next() // Validate the CRC of the fixed header.
  const data: Buffer[] = []
  let palette = false
  let closed = false
  for (const { kind, bytes, last } of chunks) {
    if (kind === 'IDAT') {
      if (closed) throw new ApplicationIconInputError('Nonconsecutive PNG image data')
      data.push(bytes)
      continue
    }
    closed = data.length > 0
    if (kind === 'IEND' && last && !bytes.length && closed) return checkScanlines(data)
    if (kind === 'PLTE' && !palette && !closed && isPalette(bytes)) {
      palette = true
      continue
    }
    if (/^[A-Z]/.test(kind) || kind === 'tRNS' || kind === 'acTL') throw new ApplicationIconInputError('Unexpected PNG chunk')
  }
  throw new ApplicationIconInputError('Incomplete application icon')
}

export function readIconRelease(source: string) {
  if (!lstatSync(source).isDirectory()) throw new ApplicationIconInputError('Expected an icon directory')
  const file = join(source, 'application-icons.json')
  if (!lstatSync(file).isFile()) throw new ApplicationIconInputError('Expected an icon catalog')
  const config: ApplicationIconCatalog = JSON.parse(readFileSync(file, 'utf8'))
  const ids = validateApplicationIcons(config)
  // Project only recognized fields. Neither file paths nor incidental fields from
  // the release source should be shipped in the application.
  const catalog = {
    icons: ids.map(id => ({ id })),
    servers: Object.fromEntries(Object.keys(config.servers).sort().map(key => [key, config.servers[key]!])),
  }
  const digest = createHash('sha256').update(JSON.stringify(catalog))
  const artwork = new Map<string, Buffer>()
  for (const id of ids) {
    const filename = join(source, id + '.png')
    if (!lstatSync(filename).isFile()) throw new ApplicationIconInputError('Expected regular PNG files')
    const bytes = readFileSync(filename)
    checkedPng(bytes)
    digest.update(createHash('sha256').update(bytes).digest())
    artwork.set(id, bytes)
  }
  return { catalog, artwork, ids, sha256: digest.digest('hex') }
}

export function releaseIconInputs(directory: string, expected = process.env.GUGU_APPLICATION_ICONS_SHA256) {
  if (expected === undefined) return undefined
  try {
    if (!/^[a-f0-9]{64}$/.test(expected)) throw new ApplicationIconInputError('Invalid icon fingerprint')
    const images = join(directory, '.local/application-icon-input', expected)
    const { catalog, artwork, ids, sha256 } = readIconRelease(images)
    if (sha256 === expected) return { catalog, ids, images, artwork }
  } catch {
    throw new ApplicationIconInputError('Packaged icon inputs are missing or invalid')
  }
  throw new ApplicationIconInputError('Packaged icon inputs differ from the expected fingerprint')
}

export function applicationIconInputs(directory: string) {
  const release = releaseIconInputs(directory)
  if (release) return release
  const config = readFileSync(join(directory, 'apps/desktop/shared/application-icons.json'), 'utf8')
  return { ids: validateApplicationIcons(JSON.parse(config)), images: join(directory, 'assets/application-icons'), artwork: undefined }
}
