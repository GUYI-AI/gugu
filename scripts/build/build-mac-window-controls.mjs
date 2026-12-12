import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform === 'darwin') {
  const archIndex = process.argv.indexOf('--arch')
  const arch = archIndex === -1 ? process.arch : process.argv[archIndex + 1]
  if (arch !== 'arm64' && arch !== 'x64') throw new Error(`Unsupported macOS architecture: ${arch}`)
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const out = join(root, 'mac-native', arch, 'window-controls.node')
  const temporary = `${out}.${process.pid}`
  const headers = join(dirname(realpathSync(process.execPath)), '..', 'include', 'node')
  mkdirSync(dirname(out), { recursive: true })
  try {
    execFileSync('xcrun', ['clang++', '-arch', arch === 'x64' ? 'x86_64' : 'arm64',
      '-mmacosx-version-min=12.0', '-bundle', '-undefined', 'dynamic_lookup', '-fobjc-arc',
      '-fvisibility=hidden', '-O2', '-I', headers, '-framework', 'AppKit',
      join(root, 'apps/desktop/native/mac-window-controls/window-controls.mm'), '-o', temporary], { stdio: 'inherit' })
    renameSync(temporary, out)
  } finally {
    rmSync(temporary, { force: true })
  }
}
