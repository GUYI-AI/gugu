import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { MAX_STICKER_BYTES, MAX_THUMBNAIL_BYTES, THUMB_EDGE } from '../../apps/desktop/src/lib/stickers/stickerLimits.ts'

const target = resolve(import.meta.dirname, '../../apps/desktop/src/components/chat/sticker-library/pigeon')
if (process.argv.length !== 3) throw new Error('Usage: node scripts/sticker-packs/prepare-pigeon.mjs <directory of numbered PNG files>')
const input = resolve(process.argv[2])
const entries = (await readdir(input, { withFileTypes: true })).flatMap(entry => {
  if (entry.name === '.DS_Store') return []
  const match = /^(\d+)-(.+)\.png$/u.exec(entry.name)
  if (!entry.isFile() || !match) throw new Error('Expected a regular numbered PNG: ' + entry.name)
  const order = Number(match[1]), name = match[2].normalize('NFC')
  if (!Number.isSafeInteger(order) || order <= 0 || name.trim() !== name || /[\\<>:"|?*\p{Cc}\p{Cf}]/u.test(name)) throw new Error('Invalid sticker number or label: ' + entry.name)
  return [{ order, id: String(order).padStart(2, '0'), name, file: entry.name }]
}).sort((a, b) => a.order - b.order)
if (!entries.length || new Set(entries.map(item => item.id)).size !== entries.length) throw new Error('Pack must have at least one sticker and unique numbers')

const staging = target + '.staging-' + process.pid, previous = target + '.previous-' + process.pid
await mkdir(staging)
try {
  for (const { file, id } of entries) {
    const source = join(input, file), original = join(staging, id + '.png')
    const stat = await lstat(source)
    if (!stat.isFile() || stat.size > MAX_STICKER_BYTES) throw new Error('Expected a regular PNG under the sticker byte limit: ' + file)
    const bytes = await readFile(source)
    const raster = sharp(bytes, { failOn: 'warning', limitInputPixels: 512 * 512 })
    const { format, width, height, hasAlpha, pages } = await raster.metadata()
    if (format !== 'png' || !width || !height || width > 512 || height > 512 || !hasAlpha || (pages ?? 1) !== 1)
      throw new Error('Expected a still transparent PNG up to 512×512: ' + file)
    const { min } = (await raster.stats()).channels.at(-1)
    if (min === 255) throw new Error('Expected transparent pixels: ' + file)
    const thumb = await raster.resize(THUMB_EDGE, THUMB_EDGE, {
      fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 },
    }).webp({ quality: 80 }).toBuffer()
    if (thumb.length > MAX_THUMBNAIL_BYTES) throw new Error('Thumbnail exceeds the sticker limit: ' + file)
    // A 256-colour palette is about a third of the RGBA size and looks the same at the size a sticker is shown.
    await writeFile(original, await sharp(bytes).png({ palette: true, quality: 100, effort: 10, compressionLevel: 9 }).toBuffer())
    await writeFile(join(staging, id + '.webp'), thumb)
  }
  const manifest = entries.map(({ id, name }) => ({ id, name }))
  await writeFile(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  // Replace the complete generated directory only after every input has decoded and passed the limits.
  const replaced = await rename(target, previous).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error
    return false
  })
  try { await rename(staging, target) }
  catch (error) {
    if (replaced) await rename(previous, target)
    throw error
  }
  if (replaced) await rm(previous, { recursive: true })
} finally {
  await rm(staging, { force: true, recursive: true })
}
process.stdout.write('Prepared ' + entries.length + ' stickers (cover: ' + entries[0].name + ')\n')
