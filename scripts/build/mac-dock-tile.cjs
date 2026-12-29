const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { packedAppDir } = require('./pack-npm-bundled-deps.cjs')

const name = 'Gugu.docktileplugin'
const dockTilePath = app => path.resolve(app, 'Contents', 'PlugIns', name)

function hasDockIcons(app) {
  const directory = path.join(app, 'Contents/Resources/application-icons')
  return fs.existsSync(directory) && fs.readdirSync(directory).some(file => file.endsWith('.png'))
}

// Called only on electron-builder's staging directory, after extraResources and before signing.
function installMacDockTile(context) {
  if (context.electronPlatformName !== 'darwin') throw new Error('Dock tiles require a macOS target')
  const app = path.resolve(packedAppDir(context), '../../..')
  const plist = path.join(app, 'Contents/Info.plist')
  const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }))
  if (!hasDockIcons(app)) {
    if (info.NSDockTilePlugIn || fs.existsSync(dockTilePath(app))) throw new Error('Unexpected Dock plug-in without icons')
    return
  }
  const id = info.CFBundleIdentifier
  if (info.NSDockTilePlugIn !== name || !/^[a-zA-Z0-9.-]+$/.test(id ?? '') || !info.CFBundleVersion) {
    throw new Error('Missing Dock tile registration or invalid macOS application identity')
  }

  const contents = path.join(dockTilePath(app), 'Contents')
  const executable = path.join(contents, 'MacOS/GuguDockTile')
  const principal = 'GuguDockTile_' + id.replace(/[.-]/g, '_')
  fs.mkdirSync(path.dirname(executable), { recursive: true })
  const pluginPlist = path.join(contents, 'Info.plist')
  fs.writeFileSync(pluginPlist, JSON.stringify({
    CFBundlePackageType: 'BNDL',
    CFBundleExecutable: 'GuguDockTile',
    CFBundleIdentifier: id + '.docktile',
    CFBundleVersion: info.CFBundleVersion,
    NSPrincipalClass: principal,
  }), { flag: 'wx' })
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', pluginPlist])
  // Dock hosts native code. An Intel app may also be installed on Apple silicon.
  execFileSync('/usr/bin/xcrun', [
    'clang', '-bundle', '-fobjc-arc', '-O2', '-framework', 'AppKit',
    '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=12.0',
    '-DGuguDockTile=' + principal, '-DGUGU_DOCK_APP_ID=@"' + id + '"',
    path.resolve(__dirname, '../../apps/desktop/native/mac-window-controls/dock-tile.m'),
    '-o', executable,
  ], { stdio: 'inherit' })
  const archs = execFileSync('/usr/bin/lipo', ['-archs', executable], { encoding: 'utf8' }).trim().split(/\s+/)
  if (!archs.includes('arm64') || !archs.includes('x86_64')) {
    throw new Error(`Missing native Dock host architecture: ${archs.join(', ')}`)
  }
}

module.exports = { installMacDockTile, dockTilePath, hasDockIcons }
