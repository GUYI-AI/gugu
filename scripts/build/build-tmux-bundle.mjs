// @@@bundle-tmux - Put the tmux the desktop app ships in tmux-bundle/.
// Mac: tmux's own pinned static build, the one gugu-server ships. It reads macOS's own terminal database and links only
// system libraries, so it runs on a Mac without Homebrew. `--arch` picks the target; electron-builder.cjs passes it.
// Linux: the build machine's tmux, which links system libraries (libc / libtinfo / libevent). GUGU_BUNDLE_TMUX overrides
// which one; without any tmux the bundle is skipped and the app falls back to `tmux` on PATH.
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertTmuxOpensWithoutHomebrew, unpackPinnedTmux } from './pinned-tmux.mjs'

const outDir = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), 'tmux-bundle')
rmSync(outDir, { recursive: true, force: true })

if (process.platform === 'darwin') {
  const arch = process.argv.includes('--arch') ? process.argv[process.argv.indexOf('--arch') + 1] : process.arch
  const binary = unpackPinnedTmux({ platform: 'darwin', arch, directory: outDir })
  const archs = execFileSync('/usr/bin/lipo', ['-archs', binary], { encoding: 'utf8' }).trim()
  if (archs !== { arm64: 'arm64', x64: 'x86_64' }[arch]) throw new Error(`tmux for darwin-${arch} is built for ${archs}`)
  assertTmuxOpensWithoutHomebrew(binary)
  console.log(`[build-tmux] bundled tmux for darwin-${arch}; it opens a window without Homebrew`)
} else {
  let source = process.env.GUGU_BUNDLE_TMUX?.trim()
  try {
    source ||= execFileSync('/usr/bin/which', ['tmux'], { encoding: 'utf8' }).trim()
  } catch {
    console.warn('[build-tmux] no tmux found to vendor — skipping bundle (set GUGU_BUNDLE_TMUX to force)')
    process.exit(0)
  }
  mkdirSync(outDir, { recursive: true })
  copyFileSync(source, join(outDir, 'tmux'))
  chmodSync(join(outDir, 'tmux'), 0o755)
  // Also proves that the copy runs on this machine.
  console.log('[build-tmux] bundled', source, '|', execFileSync(join(outDir, 'tmux'), ['-V'], { encoding: 'utf8' }).trim())
}
