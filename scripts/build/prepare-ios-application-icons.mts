import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isApplicationIconCommand } from './application-icon-catalog.mts'
import { mobileApplicationIcons, opaqueIconPng } from './application-icons.mts'

const info = { author: 'xcode', version: 1 }

/** Xcode's asset compiler supplies both phone and iPad icon dictionaries for the universal App target. */
export async function prepareIOSApplicationIcons(root: string): Promise<void> {
  const generated = path.join(root, 'apps/mobile/ios/App/GeneratedApplicationIcons')
  const catalog = path.join(generated, 'AlternateIcons.xcassets')
  // An empty or failed build must never carry a previous build's private icons.
  rmSync(generated, { recursive: true, force: true })
  const { ids, image } = mobileApplicationIcons(root)
  mkdirSync(catalog, { recursive: true })
  writeFileSync(path.join(catalog, 'Contents.json'), JSON.stringify({ info }) + '\n')
  const names: string[] = []
  for (const id of ids) {
    const png = await opaqueIconPng(image(id))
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

if (isApplicationIconCommand(import.meta.url)) {
  await prepareIOSApplicationIcons(fileURLToPath(new URL('../..', import.meta.url)))
}
