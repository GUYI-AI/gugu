import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { test } from 'vitest'
import { prepareIOSApplicationIcons } from '../../../scripts/build/prepare-ios-application-icons.mts'

const app = 'apps/mobile/ios/App'
const primary = app + '/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png'

function fixture(cleanup: (dispose: () => void) => void) {
  const root = mkdtempSync(path.join(tmpdir(), 'ios-icon-'))
  cleanup(() => rmSync(root, { recursive: true, force: true }))
  const shared = path.join(root, 'apps/desktop/shared')
  const input = path.join(root, '.local/application-icons')
  const generated = path.join(root, app, 'GeneratedApplicationIcons')
  const catalog = path.join(generated, 'AlternateIcons.xcassets')
  const config = path.join(generated, 'AlternateIcons.xcconfig')
  mkdirSync(shared, { recursive: true })
  const prepare = (...ids: unknown[]) => {
    writeFileSync(path.join(shared, 'application-icons.json'), JSON.stringify({
      icons: ids.map(id => ({ id })),
    }))
    return prepareIOSApplicationIcons(root)
  }
  return { root, input, catalog, config, prepare }
}

test('an empty build needs no private assets and drops all previous channels without touching the primary', async ({ onTestFinished }) => {
  const { root, input, catalog, config, prepare } = fixture(onTestFinished)
  const original = readFileSync(primary)
  mkdirSync(path.dirname(path.join(root, primary)), { recursive: true })
  writeFileSync(path.join(root, primary), original)
  await prepare()
  assert.deepEqual(readdirSync(catalog), ['Contents.json'])
  mkdirSync(input, { recursive: true })
  writeFileSync(path.join(input, 'sample.png'), original)
  await prepare('sample')
  const folder = path.join(catalog, 'GuguIcon-sample.appiconset')
  const { images } = JSON.parse(readFileSync(path.join(folder, 'Contents.json'), 'utf8'))
  assert.deepEqual(images, [{ idiom: 'universal', platform: 'ios', size: '1024x1024', filename: 'GuguIcon-sample.png' }])
  const meta = await sharp(path.join(folder, images[0].filename)).metadata()
  assert.equal(meta.hasAlpha, false)
  assert.equal(readFileSync(config, 'utf8').trim(), 'ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES = GuguIcon-sample')
  await prepare()
  assert.deepEqual(readdirSync(catalog), ['Contents.json'])
  assert.equal(readFileSync(config, 'utf8').trim(), 'ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES =')
  assert.deepEqual(readFileSync(path.join(root, primary)), original)
})

test('only declared, valid ids and opaque full-size PNGs enter the generated configuration', async ({ onTestFinished }) => {
  const { input, config, prepare } = fixture(onTestFinished)
  mkdirSync(input, { recursive: true })
  const png = (size: number, channels: 3 | 4, alpha = 1) =>
    sharp({ create: { width: size, height: size, channels, background: { r: 10, g: 20, b: 30, alpha } } }).png().toBuffer()
  const asset = path.join(input, 'a1.png')
  const opaque = await png(1024, 3)
  writeFileSync(asset, opaque)
  writeFileSync(path.join(input, 'more.png'), opaque)
  await prepare('more', 'a1')
  assert.equal(readFileSync(config, 'utf8').trim(), 'ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES = GuguIcon-more GuguIcon-a1')
  for (const id of ['a1', '', '0x', 'A', 'sample\n', 'x'.repeat(33), '../sample', 'auto', 'default', 1]) {
    await assert.rejects(prepare('a1', id), /Invalid or duplicate/)
    assert.ok(!existsSync(config))
  }
  await assert.rejects(prepare('missing'), /ENOENT/)
  // An alpha channel is refused even when every pixel is opaque, as on desktop.
  for (const alpha of [0.5, 1]) {
    writeFileSync(asset, await png(1024, 4, alpha))
    await assert.rejects(prepare('a1'), /without an alpha channel/)
  }
  writeFileSync(asset, await png(512, 3))
  await assert.rejects(prepare('a1'), /1024 × 1024/)
  assert.ok(!existsSync(config))
})

test('Debug and Release compile the alternate catalog for iPhone and iPad and keep the installed icon', () => {
  const project = readFileSync(app + '/App.xcodeproj/project.pbxproj', 'utf8')
  const targets = project.split('isa = XCBuildConfiguration;').filter(part => part.includes('ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;'))
  assert.equal(targets.length, 2)
  for (const target of targets) {
    assert.match(target, /baseConfigurationReference = \w+ \/\* AlternateIcons\.xcconfig \*\//)
    assert.match(target, /TARGETED_DEVICE_FAMILY = "1,2"/)
  }
  assert.match(project, /path = GeneratedApplicationIcons\/AlternateIcons\.xcconfig;/)
  assert.match(project, /path = GeneratedApplicationIcons\/AlternateIcons\.xcassets;/)
  assert.match(project, /AlternateIcons\.xcassets in Resources \*\/,/)
  assert.doesNotMatch(readFileSync(app + '/App/Info.plist', 'utf8'), /CFBundleAlternateIcons/)
})
