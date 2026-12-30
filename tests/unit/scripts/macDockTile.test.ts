import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'

const load = createRequire(import.meta.url)
const { dockTilePath, installMacDockTile } = load('../../../scripts/build/mac-dock-tile.cjs')
const { dockTileSigningOptions } = load('../../../scripts/release/developer-id-mac-sign.cjs')

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture() {
  const appOutDir = mkdtempSync(join(tmpdir(), 'dock-tile-'))
  dirs.push(appOutDir)
  const productFilename = 'Example Beta'
  const app = join(appOutDir, productFilename + '.app')
  const tile = dockTilePath(app)
  const context = { appOutDir, packager: { appInfo: { productFilename } }, electronPlatformName: 'darwin' }
  const options = {
    app, binaries: ['other'],
    ignore: (file: string) => file.startsWith(join(app, 'Contents', 'PlugIns')),
    optionsForFile: (file: string) => ({ entitlements: file === app ? 'main' : 'helper' }),
  }
  return { context, app, tile, options }
}

test('a stock build keeps the original signing policy', () => {
  const { options } = fixture()
  expect(dockTileSigningOptions(options)).toBe(options)
})

test('signs the Dock bundle once without letting other plug-ins or app permissions through', () => {
  const { tile, options, app } = fixture()
  mkdirSync(tile, { recursive: true })
  const sign = dockTileSigningOptions(options)
  expect(sign.binaries).toEqual(['other', tile])
  expect(sign.ignore(tile)).toBe(false)
  expect(sign.ignore(join(tile, 'Contents/MacOS/GuguDockTile'))).toBe(true)
  expect(sign.ignore(tile + '-other')).toBe(true)
  expect(sign.optionsForFile(tile)).toEqual({ entitlements: [], hardenedRuntime: true })
  expect(sign.optionsForFile(app)).toEqual({ entitlements: 'main' })
  expect(sign.optionsForFile(join(app, 'Contents/Frameworks/Helper.app'))).toEqual({ entitlements: 'helper' })
})

test.runIf(process.platform === 'darwin')('assembles the registered extension only for a bundle with local icons', () => {
  const { app, context, tile } = fixture()
  const assets = join(app, 'Contents/Resources/application-icons')
  const plist = join(app, 'Contents/Info.plist')
  const info = { CFBundleIdentifier: 'org.example.beta', CFBundleVersion: '23' }
  mkdirSync(join(app, 'Contents'), { recursive: true })
  writeFileSync(plist, JSON.stringify(info))
  installMacDockTile(context)
  expect(existsSync(tile)).toBe(false)
  mkdirSync(assets, { recursive: true })
  writeFileSync(join(assets, 'local.png'), 'fixture')
  expect(() => installMacDockTile(context)).toThrow(/registration/)
  writeFileSync(plist, JSON.stringify({ ...info, NSDockTilePlugIn: 'Gugu.docktileplugin' }))
  installMacDockTile(context)
  const plugin = JSON.parse(execFileSync('/usr/bin/plutil', [
    '-convert', 'json', '-o', '-', join(tile, 'Contents/Info.plist'),
  ], { encoding: 'utf8' }))
  expect(plugin.CFBundleIdentifier).toBe('org.example.beta.docktile')
  expect(plugin.CFBundleVersion).toBe('23')
  expect(plugin.NSPrincipalClass).toBe('GuguDockTile_org_example_beta')
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', tile])
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', tile])
}, 60_000)
