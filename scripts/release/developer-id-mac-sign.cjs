const fs = require('node:fs')
const { createRequire } = require('node:module')
const os = require('node:os')
const { dockTilePath } = require('../build/mac-dock-tile.cjs')
const path = require('node:path')

// @electron/osx-sign treats every binary resource (fonts/images/wasm/archives)
// as executable code. Those files are sealed by their enclosing bundle. Only
// Mach-O code and nested bundles need individual Developer ID signatures.
const MACH_O = new Set([0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca])
function isCode(file) {
  const stat = fs.statSync(file)
  if (stat.isDirectory()) return true
  const header = Buffer.alloc(4)
  const fd = fs.openSync(file, 'r')
  try {
    return fs.readSync(fd, header, 0, 4, 0) === 4 && MACH_O.has(header.readUInt32BE(0))
  } finally {
    fs.closeSync(fd)
  }
}

module.exports = async function sign(options) {
  const electronRequire = createRequire(require.resolve('electron-builder/package.json'))
  const builderRequire = createRequire(electronRequire.resolve('app-builder-lib/package.json'))
  const { signAsync } = builderRequire('@electron/osx-sign')
  const signing = dockTileSigningOptions(options)
  let code = 0
  let resources = 0
  const started = Date.now()
  // @electron/osx-sign runs `codesign` through PATH. While it signs, that name resolves to
  // codesign-timestamp-retry.sh, which signs a file again when Apple's timestamp server refuses it.
  const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-codesign-'))
  fs.copyFileSync(path.join(__dirname, 'codesign-timestamp-retry.sh'), path.join(shimDir, 'codesign'))
  fs.chmodSync(path.join(shimDir, 'codesign'), 0o755)
  const previousPath = process.env.PATH
  process.env.PATH = `${shimDir}${path.delimiter}${previousPath ?? ''}`
  try {
    await signAsync({
      ...signing,
      ignore(file) {
        if (signing.ignore?.(file)) return true
        if (isCode(file)) { code++; return false }
        resources++
        return true
      },
    })
  } finally {
    process.env.PATH = previousPath
    fs.rmSync(shimDir, { recursive: true, force: true })
  }
  process.stdout.write(`[mac-signing] signed ${code} code paths; sealed ${resources} resources in bundle; ${((Date.now() - started) / 1000).toFixed(1)}s\n`)
}

module.exports.isCode = isCode

// app-builder-lib ignores Contents/PlugIns and osx-sign only discovers .app
// and .framework bundles. Sign this one bundle as a unit, before its parent.
// It needs neither Electron's JIT permissions nor the app's keychain groups.
function dockTileSigningOptions(options) {
  const tile = dockTilePath(options.app)
  if (!fs.existsSync(tile)) return options
  return {
    ...options,
    binaries: [...(options.binaries ?? []), tile],
    ignore: file => file !== tile && options.ignore?.(file),
    optionsForFile: file => file === tile
      ? { entitlements: [], hardenedRuntime: true }
      : options.optionsForFile?.(file),
  }
}

module.exports.dockTileSigningOptions = dockTileSigningOptions
