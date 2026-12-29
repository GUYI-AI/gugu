import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const info = { author: 'xcode', version: 1 }

function iconIds(root: string): string[] {
  const { icons } = JSON.parse(readFileSync(path.join(root, 'apps/desktop/shared/application-icons.json'), 'utf8'))
  if (!Array.isArray(icons)) throw new Error('Expected an application icon list')
  const ids = new Set<string>()
  for (const entry of icons) {
    const id = entry?.id
    if (typeof id !== 'string' || !/^[a-z][a-z0-9]{0,31}$/.test(id) || id === 'default' || id === 'auto' || ids.has(id)) {
      throw new Error('Invalid or duplicate application icon id')
    }
    ids.add(id)
  }
  return [...ids]
}

async function iconPng(input: string): Promise<Buffer> {
  const bytes = readFileSync(input)
  const image = sharp(bytes, { limitInputPixels: 1024 * 1024 })
  const meta = await image.metadata()
  if (meta.format !== 'png' || meta.width !== 1024 || meta.height !== 1024) throw new Error('Expected a 1024x1024 PNG')
  if (!(await image.stats()).isOpaque) throw new Error('Application icons must be opaque')
  return meta.hasAlpha ? image.removeAlpha().png().toBuffer() : bytes
}

/** Xcode's asset compiler supplies both phone and iPad icon dictionaries for the universal App target. */
export async function prepareIOSApplicationIcons(root: string): Promise<void> {
  const generated = path.join(root, 'apps/mobile/ios/App/GeneratedApplicationIcons')
  const catalog = path.join(generated, 'AlternateIcons.xcassets')
  // An empty or failed build must never carry a previous build's private icons.
  rmSync(generated, { recursive: true, force: true })
  const ids = iconIds(root)
  mkdirSync(catalog, { recursive: true })
  writeFileSync(path.join(catalog, 'Contents.json'), JSON.stringify({ info }) + '\n')
  const names: string[] = []
  for (const id of ids) {
    const png = await iconPng(path.join(root, '.local/application-icons', id + '.png'))
    const name = 'GuguIcon-' + id
    const folder = path.join(catalog, name + '.appiconset')
    mkdirSync(folder)
    const images = [{ filename: name + '.png', idiom: 'universal', platform: 'ios', size: '1024x1024' }]
    writeFileSync(path.join(folder, name + '.png'), png)
    writeFileSync(path.join(folder, 'Contents.json'), JSON.stringify({ images, info }) + '\n')
    names.push(name)
  }
  // The App target requires this file. Publish it only after every asset is ready.
  writeFileSync(path.join(generated, 'AlternateIcons.xcconfig'), 'ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES = ' + names.join(' ') + '\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await prepareIOSApplicationIcons(fileURLToPath(new URL('../..', import.meta.url)))
}
