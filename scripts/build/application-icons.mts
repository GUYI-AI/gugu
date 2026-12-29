import { lstat, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ApplicationIconCatalog } from '../../apps/desktop/shared/application-icon'

const root = fileURLToPath(new URL('../../', import.meta.url))

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z][a-z0-9]{0,31}$/.test(id)
    && !/^(?:default|auto|aux|con|prn|nul|com[1-9]|lpt[1-9])$/.test(id)
}

function isOrigin(key: string): boolean {
  const url = URL.parse(key)
  return url?.protocol === 'https:' && url.origin === key
}

/** The only accepted mapping is a complete canonical origin to one packaged identifier. */
export function validateApplicationIcons({ icons, servers }: ApplicationIconCatalog): string[] {
  if (!Array.isArray(icons) || !servers || typeof servers !== 'object' || Array.isArray(servers)) {
    throw new Error('Expected an application icon list and server map')
  }
  const ids = new Set<string>()
  for (const icon of icons) {
    const id = icon?.id
    if (!validId(id) || ids.has(id)) throw new Error('Invalid or duplicate application icon id')
    ids.add(id)
  }
  const used = new Set<string>()
  for (const [origin, id] of Object.entries(servers)) {
    if (!isOrigin(origin) || !ids.has(id)) throw new Error('Unknown application icon or invalid HTTPS origin')
    used.add(id)
  }
  if (ids.size !== used.size) throw new Error('Unreferenced application icon')
  return [...ids]
}

export async function readApplicationIconIds(directory: string) {
  const config = await readFile(join(directory, 'apps/desktop/shared/application-icons.json'), 'utf8')
  return validateApplicationIcons(JSON.parse(config))
}

async function removeGeneratedIcons(directory: string): Promise<void> {
  const state = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!state) return
  if (!state.isDirectory()) throw new Error('Expected an application icon output directory')
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (/^[a-z][a-z0-9]{0,31}\.(?:png|ico)$/.test(entry.name)) {
      if (!entry.isFile()) throw new Error('Unexpected application icon output type')
      await unlink(join(directory, entry.name))
    }
  }
}

// @@@application-icon-ico - Windows supports PNG payloads in ICO entries. Each row
// holds the offset of its own image. A zero dimension is the 256px sentinel.
async function windowsIcon(png: Buffer): Promise<Buffer> {
  const { default: sharp } = await import('sharp')
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
  const header = Buffer.alloc(6 + 16 * sizes.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  let offset = header.length
  const payloads = []
  for (const [index, size] of sizes.entries()) {
    const image = await sharp(png).resize(size, size).ensureAlpha().png().toBuffer()
    const at = 6 + index * 16
    header[at] = header[at + 1] = size === 256 ? 0 : size
    header.writeUInt16LE(1, at + 4)
    header.writeUInt16LE(32, at + 6)
    header.writeUInt32LE(image.length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    payloads.push(image)
    offset += image.length
  }
  return Buffer.concat([header, ...payloads])
}

async function iconPng(input: string): Promise<Buffer> {
  if (!(await lstat(input)).isFile()) throw new Error('A packaged icon must be a regular file')
  const { default: sharp } = await import('sharp')
  const image = sharp(await readFile(input), { limitInputPixels: 1024 * 1024 })
  const meta = await image.metadata()
  if (meta.format !== 'png' || meta.width !== 1024 || meta.height !== 1024 || meta.hasAlpha || (meta.pages ?? 1) !== 1) {
    throw new Error('Expected a single opaque 1024 × 1024 PNG without an alpha channel')
  }
  return image.toColourspace('srgb').png().toBuffer()
}

export async function prepareApplicationIcons(directory = root, target: 'mobile' | 'win32' | 'darwin' = 'mobile', output?: string) {
  const out = output ?? join(directory, '.local/application-icons')
  // A new build can retire a channel, including the last one. Clear only generated icon files.
  await removeGeneratedIcons(out)
  const ids = await readApplicationIconIds(directory)
  if (ids.length) await mkdir(out, { recursive: true })
  for (const id of ids) {
    const png = await iconPng(join(directory, 'assets/application-icons', id + '.png'))
    await writeFile(join(out, id + '.png'), png)
    if (target === 'win32') await writeFile(join(out, id + '.ico'), await windowsIcon(png))
  }
  return ids
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await prepareApplicationIcons()
}
