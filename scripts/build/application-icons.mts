import { lstat, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applicationIconInputs, isApplicationIconCommand, MAX_APPLICATION_ICON_BYTES } from './application-icon-catalog.mts'

const root = fileURLToPath(new URL('../../', import.meta.url))

export { validateApplicationIcons } from './application-icon-catalog.mts'

export function mobileApplicationIcons(directory: string) {
  const { ids, artwork } = applicationIconInputs(directory)
  // A cache can contain the same identifier from a different release. Always
  // consume the bytes whose digest was checked when the build has a pin.
  return {
    ids,
    image: (id: string) => artwork ? artwork.get(id)! : join(directory, '.local/application-icons', id + '.png'),
  }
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

async function iconPng(input: string, checked: Buffer | undefined): Promise<Buffer> {
  if (!checked && !(await lstat(input)).isFile()) throw new Error('A packaged icon must be a regular file')
  const bytes = checked ?? await readFile(input)
  if (bytes.length > MAX_APPLICATION_ICON_BYTES) throw new Error('Application icon exceeds 50 KiB')
  return opaqueIconPng(bytes)
}

/** What every packaged icon must be, on desktop and mobile; returned re-encoded as sRGB. */
export async function opaqueIconPng(input: string | Buffer): Promise<Buffer> {
  const { default: sharp } = await import('sharp')
  const bytes = typeof input === 'string' ? await readFile(input) : input
  const image = sharp(bytes, { limitInputPixels: 1024 * 1024 })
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
  const { ids, images, artwork } = applicationIconInputs(directory)
  if (ids.length) await mkdir(out, { recursive: true })
  for (const id of ids) {
    const png = await iconPng(join(images, id + '.png'), artwork?.get(id))
    await writeFile(join(out, id + '.png'), png)
    if (target === 'win32') await writeFile(join(out, id + '.ico'), await windowsIcon(png))
  }
  return ids
}

if (isApplicationIconCommand(import.meta.url)) {
  await prepareApplicationIcons()
}
